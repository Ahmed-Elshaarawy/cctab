import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	branchExists,
	changeSummary,
	git,
	listWorktrees,
} from "../src/core/git.js";
import {
	cleanVerdict,
	createWorktree,
	forgetRun,
	type Run,
	type RunItem,
	readRuns,
	removeWorktree,
	saveRun,
	unlockWorktree,
} from "../src/core/runs.js";

const tmp = () =>
	fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cctab-run-")));
const ID = ["-c", "user.email=test@example.com", "-c", "user.name=test"];

function repo(): string {
	const dir = path.join(tmp(), "app");
	fs.mkdirSync(dir);
	git(dir, ["init", "-q", "-b", "main"]);
	fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
	git(dir, ["add", "."]);
	git(dir, [...ID, "commit", "-q", "-m", "init"]);
	return dir;
}

/** A pid that certainly isn't running any more. */
function deadPid(): number {
	const r = spawnSync(process.execPath, ["-e", ""]);
	return r.pid ?? 999_999;
}

function newRun(dir: string, pid = process.pid): Run {
	return {
		id: "abc123",
		repo: dir,
		task: "t",
		createdAt: Date.now(),
		baseBranch: "main",
		baseSha: git(dir, ["rev-parse", "HEAD"]),
		budgetUSD: null,
		pid,
		items: [],
	};
}
function item(run: Run, n = 1): RunItem {
	const wt = createWorktree(run, n);
	const it: RunItem = {
		n,
		...wt,
		sessionId: "s",
		status: "done",
		costUSD: 0,
		turns: 0,
		startedAt: 0,
	};
	run.items.push(it);
	return it;
}

beforeEach(() => {
	process.env.CCTAB_CONFIG_DIR = tmp();
});

describe("run worktrees", () => {
	it("creates a new, locked worktree next to the repo and never reuses one", () => {
		const dir = repo();
		const run = newRun(dir);
		const it1 = item(run);
		expect(it1.path).toBe(
			path.join(path.dirname(dir), "app.cctab", "abc123-1"),
		);
		expect(it1.branch).toBe("cctab/abc123-1");
		const w = listWorktrees(dir).find((x) => x.branch === it1.branch);
		expect(w?.locked).toBe(`cctab run abc123 (pid ${process.pid})`);
		expect(() => createWorktree(run, 1)).toThrow(/never reuses/);
		// The main checkout isn't touched: no new files in it.
		expect(git(dir, ["status", "--porcelain"])).toBe("");
	});

	it("keeps a worktree while its run is alive", () => {
		const run = newRun(repo());
		const it1 = item(run);
		expect(cleanVerdict(run, it1)).toEqual({
			action: "keep",
			reason: "still running",
		});
	});

	it("keeps uncommitted work and commits the base doesn't have", () => {
		const run = newRun(repo());
		const dirty = item(run, 1);
		const committed = item(run, 2);
		unlockWorktree(run, dirty.path);
		unlockWorktree(run, committed.path);
		fs.writeFileSync(path.join(dirty.path, "new.txt"), "x");
		expect(cleanVerdict(run, dirty)).toEqual({
			action: "keep",
			reason: "1 uncommitted change",
		});
		fs.writeFileSync(path.join(committed.path, "a.txt"), "two\n");
		git(committed.path, [...ID, "commit", "-qam", "work"]);
		expect(cleanVerdict(run, committed)).toEqual({
			action: "keep",
			reason: "1 commit not in main",
		});
		expect(changeSummary(committed.path, run.baseSha)).toMatch(
			/1 file changed/,
		);
		// Once merged into main, it's safe to remove.
		git(run.repo, [...ID, "merge", "-q", "--ff-only", committed.branch]);
		expect(cleanVerdict(run, committed)).toEqual({
			action: "remove",
			staleLock: false,
		});
	});

	it("keeps worktrees locked by anything else, or switched to another branch", () => {
		const run = newRun(repo());
		const it1 = item(run);
		git(run.repo, ["worktree", "unlock", it1.path]);
		git(run.repo, ["worktree", "lock", "--reason", "my own lock", it1.path]);
		expect(cleanVerdict(run, it1)).toEqual({
			action: "keep",
			reason: "locked by something other than this run",
		});
		git(run.repo, ["worktree", "unlock", it1.path]);
		git(it1.path, ["switch", "-q", "-c", "mine"]);
		expect(cleanVerdict(run, it1).action).toBe("keep");
	});

	it("removes a clean, finished worktree and its branch, even after a crash left our lock", () => {
		const run = newRun(repo(), deadPid());
		const it1 = item(run);
		const v = cleanVerdict(run, it1);
		expect(v).toEqual({ action: "remove", staleLock: true });
		expect(removeWorktree(run, it1, true)).toBe(true);
		expect(fs.existsSync(it1.path)).toBe(false);
		expect(branchExists(run.repo, it1.branch)).toBe(false);
		expect(cleanVerdict(run, it1)).toEqual({
			action: "forget",
			reason: "the worktree is already gone",
		});
	});

	it("stores runs without clobbering other runs", () => {
		const a = { ...newRun(repo()), id: "aaaaaa" };
		const b = { ...a, id: "bbbbbb" };
		saveRun(a);
		saveRun(b);
		saveRun({ ...a, task: "changed" });
		expect(
			readRuns()
				.map((r) => `${r.id}:${r.task}`)
				.sort(),
		).toEqual(["aaaaaa:changed", "bbbbbb:t"]);
		forgetRun("aaaaaa");
		expect(readRuns().map((r) => r.id)).toEqual(["bbbbbb"]);
	});
});

describe("displayPath", () => {
	it("shows a worktree next to the repo relative to the repo, and far-away paths in full", async () => {
		const { displayPath } = await import("../src/core/runs.js");
		const root = tmp();
		const repoDir = path.join(root, "app");
		const wt = path.join(root, "app.cctab", "abc123-1");
		fs.mkdirSync(repoDir);
		fs.mkdirSync(wt, { recursive: true });
		expect(displayPath(wt, repoDir)).toBe(
			path.join("..", "app.cctab", "abc123-1"),
		);
		const far = path.join(tmp(), "x", "y", "z");
		fs.mkdirSync(far, { recursive: true });
		expect(displayPath(wt, far)).toBe(wt);
	});
});
