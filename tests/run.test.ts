import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeArgs, startRun } from "../src/commands/run.js";
import { cleanRuns } from "../src/commands/run-manage.js";
import { branchExists, git, listWorktrees } from "../src/core/git.js";
import { readRuns } from "../src/core/runs.js";

const FAKE = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"fake-claude.mjs",
);
const ID = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
const tmp = () =>
	fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cctab-run-")));

function repo(): string {
	const dir = path.join(tmp(), "app");
	fs.mkdirSync(dir);
	git(dir, ["init", "-q", "-b", "main"]);
	fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
	git(dir, ["add", "."]);
	git(dir, [...ID, "commit", "-q", "-m", "init"]);
	return dir;
}

function sink() {
	const out = new PassThrough();
	let text = "";
	out.on("data", (d) => {
		text += d;
	});
	return { out, text: () => text };
}

let argsFile: string;
beforeEach(() => {
	process.env.CCTAB_CONFIG_DIR = tmp();
	process.env.CCTAB_CLAUDE_BIN = FAKE;
	argsFile = path.join(tmp(), "args.jsonl");
	process.env.FAKE_CLAUDE_ARGS = argsFile;
	delete process.env.FAKE_CLAUDE_MODE;
});

describe("cctab run", () => {
	it("passes the safety flags and splits the budget", () => {
		const a = claudeArgs({ task: "t", n: 4, budget: 2 }, "sid");
		expect(a).toEqual(
			expect.arrayContaining([
				"--permission-mode",
				"acceptEdits",
				"--permission-prompts",
				"none",
			]),
		);
		expect(a[a.indexOf("--max-budget-usd") + 1]).toBe("0.50");
		expect(a.slice(0, 2)).toEqual(["-p", "t"]);
	});

	it("runs each copy in its own new worktree, leaves the main checkout alone, and records cost", async () => {
		const dir = repo();
		const s = sink();
		const run = await startRun({
			task: "add a file",
			n: 2,
			yes: true,
			cwd: dir,
			out: s.out,
		});
		expect(run.items.map((i) => i.status)).toEqual(["done", "done"]);
		expect(run.items[0]?.costUSD).toBe(0.05);
		const calls = fs
			.readFileSync(argsFile, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(calls.map((c) => path.basename(c.cwd)).sort()).toEqual([
			`${run.id}-1`,
			`${run.id}-2`,
		]);
		// The edits happened in the worktrees only.
		expect(fs.existsSync(path.join(dir, "made-by-run.txt"))).toBe(false);
		expect(git(dir, ["status", "--porcelain"])).toBe("");
		for (const i of run.items)
			expect(fs.existsSync(path.join(i.path, "made-by-run.txt"))).toBe(true);
		// Locks are lifted once the run is over.
		expect(listWorktrees(dir).filter((w) => w.locked !== null)).toEqual([]);
		expect(s.text()).toMatch(/1 new file/);
		expect(readRuns()[0]?.items.map((i) => i.status)).toEqual(["done", "done"]);
	});

	it("reports failures and budget stops", async () => {
		const dir = repo();
		process.env.FAKE_CLAUDE_MODE = "crash";
		const failed = await startRun({
			task: "x",
			n: 1,
			yes: true,
			cwd: dir,
			out: sink().out,
		});
		expect(failed.items[0]).toMatchObject({
			status: "failed",
			result: "Error: something went wrong",
		});
		process.env.FAKE_CLAUDE_MODE = "budget";
		const over = await startRun({
			task: "x",
			n: 1,
			budget: 1,
			yes: true,
			cwd: dir,
			out: sink().out,
		});
		expect(over.items[0]?.status).toBe("over-budget");
	});

	it("refuses bad input before creating anything", async () => {
		const dir = repo();
		await expect(
			startRun({ task: "", n: 1, yes: true, cwd: dir }),
		).rejects.toThrow(/quotes/);
		await expect(
			startRun({ task: "x", n: 9, yes: true, cwd: dir }),
		).rejects.toThrow(/-n/);
		await expect(
			startRun({ task: "x", n: 1, budget: 0, yes: true, cwd: dir }),
		).rejects.toThrow(/budget/);
		await expect(
			startRun({ task: "x", n: 1, yes: true, cwd: tmp() }),
		).rejects.toThrow(/git repository/);
		expect(listWorktrees(dir)).toHaveLength(1);
	});

	it("refuses a home folder kept in git, and a repository without commits", async () => {
		const dir = repo();
		const saved = {
			HOME: process.env.HOME,
			USERPROFILE: process.env.USERPROFILE,
		};
		process.env.HOME = dir;
		process.env.USERPROFILE = dir;
		try {
			await expect(
				startRun({ task: "x", n: 1, yes: true, cwd: dir }),
			).rejects.toThrow(/home folder/);
		} finally {
			for (const [k, v] of Object.entries(saved))
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
		}
		expect(listWorktrees(dir)).toHaveLength(1);
		const empty = path.join(tmp(), "empty");
		fs.mkdirSync(empty);
		git(empty, ["init", "-q"]);
		await expect(
			startRun({ task: "x", n: 1, yes: true, cwd: empty }),
		).rejects.toThrow(/no commits/);
	});
});

describe("cctab run --clean", () => {
	it("removes only finished worktrees with nothing to lose, and says why it keeps the rest", async () => {
		const dir = repo();
		const run = await startRun({
			task: "x",
			n: 3,
			yes: true,
			cwd: dir,
			out: sink().out,
		});
		const [plain, dirty, committed] = run.items;
		if (!plain || !dirty || !committed) throw new Error("expected 3 items");
		// #1: throw away its untracked file, so nothing is left to lose.
		fs.rmSync(path.join(plain.path, "made-by-run.txt"));
		// #2 keeps its uncommitted file. #3 commits its work.
		git(committed.path, ["add", "."]);
		git(committed.path, [...ID, "commit", "-q", "-m", "work"]);

		const s = sink();
		await cleanRuns(s.out, true);
		expect(fs.existsSync(plain.path)).toBe(false);
		expect(branchExists(dir, plain.branch)).toBe(false);
		expect(fs.existsSync(path.join(dirty.path, "made-by-run.txt"))).toBe(true);
		expect(branchExists(dir, committed.branch)).toBe(true);
		expect(s.text()).toMatch(/1 uncommitted change/);
		expect(s.text()).toMatch(/1 commit not in main/);
		expect(readRuns()[0]?.items.map((i) => i.n)).toEqual([2, 3]);
	});

	it("never touches a worktree it didn't create", async () => {
		const dir = repo();
		const mine = path.join(path.dirname(dir), "mine");
		git(dir, ["worktree", "add", "-q", "-b", "mine", mine]);
		await cleanRuns(sink().out, true);
		expect(fs.existsSync(mine)).toBe(true);
		expect(branchExists(dir, "mine")).toBe(true);
	});
});
