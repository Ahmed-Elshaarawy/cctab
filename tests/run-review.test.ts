// Regression tests for the v1.0 review findings.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	claudeArgs,
	resolveClaude,
	STDIN_PROMPT,
	startRun,
} from "../src/commands/run.js";
import { git, listWorktrees } from "../src/core/git.js";
import { cleanVerdict, type Run, readRuns, saveRun } from "../src/core/runs.js";

const FAKE = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"fake-claude.mjs",
);
const ID = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
const tmp = () =>
	fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cctab-rr-")));
const quiet = () => {
	const out = new PassThrough();
	out.resume();
	return out;
};

function repo(): string {
	const dir = path.join(tmp(), "app");
	fs.mkdirSync(dir);
	git(dir, ["init", "-q", "-b", "main"]);
	fs.writeFileSync(path.join(dir, ".gitignore"), "results/\n");
	fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
	git(dir, ["add", "."]);
	git(dir, [...ID, "commit", "-q", "-m", "init"]);
	return dir;
}

const children: { kill: () => boolean }[] = [];
beforeEach(() => {
	process.env.CCTAB_CONFIG_DIR = tmp();
	process.env.CCTAB_CLAUDE_BIN = FAKE;
	delete process.env.FAKE_CLAUDE_MODE;
	delete process.env.FAKE_CLAUDE_STDIN;
	delete process.env.FAKE_CLAUDE_ARGS;
});
afterEach(() => {
	for (const c of children.splice(0)) c.kill();
});

describe("finding: claude on Windows (npm installs a .cmd shim)", () => {
	it("prefers claude.exe, falls back to claude.cmd, and marks the shim", () => {
		const a = tmp();
		const b = tmp();
		fs.writeFileSync(path.join(b, "claude.cmd"), "");
		const env = { PATH: `${a};${b}` };
		expect(resolveClaude(env, "win32")).toEqual({
			cmd: path.join(b, "claude.cmd"),
			pre: [],
			viaCmd: true,
		});
		fs.writeFileSync(path.join(a, "claude.exe"), "");
		expect(resolveClaude(env, "win32")).toMatchObject({
			cmd: path.join(a, "claude.exe"),
			viaCmd: false,
		});
		expect(resolveClaude({}, "linux")).toMatchObject({ cmd: "claude" });
	});
});

describe("finding: task text that claude would misread", () => {
	it("keeps a task starting with - from being read as an option", () => {
		const a = claudeArgs({ task: "--dry-run is broken", n: 1 }, "sid");
		expect(a[1]).toBe(" --dry-run is broken");
	});

	it("sends a long task on stdin under a fixed prompt", async () => {
		const dir = repo();
		const got = path.join(tmp(), "stdin.txt");
		process.env.FAKE_CLAUDE_STDIN = got;
		const argsFile = path.join(tmp(), "args.jsonl");
		process.env.FAKE_CLAUDE_ARGS = argsFile;
		const task = `fix it ${"x".repeat(20_000)}`;
		const run = await startRun({
			task,
			n: 1,
			yes: true,
			cwd: dir,
			out: quiet(),
		});
		expect(run.items[0]?.status).toBe("done");
		expect(fs.readFileSync(got, "utf8")).toBe(task);
		const { args } = JSON.parse(fs.readFileSync(argsFile, "utf8"));
		expect(args[1]).toBe(STDIN_PROMPT);
	});

	it("refuses a model name with shell characters", async () => {
		await expect(
			startRun({
				task: "x",
				n: 1,
				model: "sonnet&calc",
				yes: true,
				cwd: repo(),
			}),
		).rejects.toThrow(/model/);
	});
});

describe("finding: errors reported as subtype success", () => {
	it("marks is_error results failed, with Claude Code's message", async () => {
		process.env.FAKE_CLAUDE_MODE = "autherror";
		const run = await startRun({
			task: "x",
			n: 1,
			yes: true,
			cwd: repo(),
			out: quiet(),
		});
		expect(run.items[0]).toMatchObject({
			status: "failed",
			result: "Invalid API key",
		});
	});
});

describe("finding: a run that outlives cctab", () => {
	it("keeps the worktree while its claude process is alive, even with cctab gone", async () => {
		const dir = repo();
		const run = await startRun({
			task: "x",
			n: 1,
			yes: true,
			cwd: dir,
			out: quiet(),
		});
		const item = run.items[0];
		if (!item) throw new Error("no item");
		fs.rmSync(path.join(item.path, "made-by-run.txt"));
		// Pretend cctab crashed mid-run: its own pid is dead, the claude child is still working.
		const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"]);
		children.push(child);
		const crashed: Run = {
			...run,
			pid: 999_999_99,
			items: [{ ...item, status: "running", pid: child.pid }],
		};
		expect(cleanVerdict(crashed, crashed.items[0] as Run["items"][0])).toEqual({
			action: "keep",
			reason: "still running",
		});
		// A finished item's old pid doesn't count (it may belong to another program now).
		const finished = { ...crashed.items[0], status: "done" } as Run["items"][0];
		expect(cleanVerdict(crashed, finished).action).toBe("remove");
	});

	it("starts nothing and leaves nothing behind when a worktree can't be made", async () => {
		const dir = repo();
		// A file where the worktrees folder should go: git worktree add fails.
		fs.writeFileSync(`${dir}.cctab`, "");
		await expect(
			startRun({ task: "x", n: 2, yes: true, cwd: dir, out: quiet() }),
		).rejects.toThrow(/nothing was started/);
		expect(listWorktrees(dir)).toHaveLength(1);
		expect(readRuns()).toEqual([]);
		expect(git(dir, ["branch", "--list", "cctab/*"])).toBe("");
	});
});

describe("finding: gitignored output", () => {
	it("keeps a worktree whose only change is a gitignored file", async () => {
		const run = await startRun({
			task: "x",
			n: 1,
			yes: true,
			cwd: repo(),
			out: quiet(),
		});
		const item = run.items[0];
		if (!item) throw new Error("no item");
		fs.rmSync(path.join(item.path, "made-by-run.txt"));
		fs.mkdirSync(path.join(item.path, "results"));
		fs.writeFileSync(
			path.join(item.path, "results", "report.md"),
			"# findings\n",
		);
		const v = cleanVerdict(run, item);
		expect(v.action).toBe("keep");
		expect(v.action === "keep" && v.reason).toMatch(/gitignored.*results\//);
	});
});

describe("finding: two cctab processes saving at once", () => {
	it("stores each run in its own file, so one save can't drop another run", () => {
		const base = {
			repo: "r",
			task: "t",
			createdAt: 0,
			baseBranch: null,
			baseSha: "0",
			budgetUSD: null,
			pid: 1,
			items: [],
		};
		saveRun({ ...base, id: "aaaaaa" });
		// Another process read the store before "aaaaaa" existed and now saves its own run.
		saveRun({ ...base, id: "bbbbbb" });
		expect(
			readRuns()
				.map((r) => r.id)
				.sort(),
		).toEqual(["aaaaaa", "bbbbbb"]);
		const dir = path.join(process.env.CCTAB_CONFIG_DIR as string, "runs");
		expect(fs.readdirSync(dir).sort()).toEqual(["aaaaaa.json", "bbbbbb.json"]);
	});
});

describe("Ctrl+C message in a terminal", () => {
	it("isn't erased by the next redraw of the live table", async () => {
		const { LiveTable } = await import("../src/commands/run.js");
		const { StreamReader } = await import("../src/core/stream.js");
		let text = "";
		const out = Object.assign(new PassThrough(), { isTTY: true, columns: 100 });
		out.on("data", (d) => {
			text += d;
		});
		const item = {
			n: 1,
			path: "p",
			branch: "cctab/x-1",
			sessionId: "s",
			status: "running" as const,
			costUSD: 0,
			turns: 0,
			startedAt: Date.now(),
		};
		const table = new LiveTable(out, [
			{
				item,
				reader: new StreamReader(),
				child: null,
				stderr: [],
				exited: Promise.resolve(),
			},
		]);
		table.draw();
		table.note("Stopping: test");
		const before = text.length;
		table.draw();
		// The redraw after the note must not move the cursor up over it.
		expect(text.slice(before)).not.toContain("\x1b[1A");
		expect(text).toContain("Stopping: test");
	});
});
