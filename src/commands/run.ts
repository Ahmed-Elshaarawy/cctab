// `cctab run "task"`: unattended Claude Code runs, each in its own new worktree, with live cost.
// Safety (see core/runs.ts): new worktree + branch per run, locked while live, never reused;
// runs may edit files in their worktree only (acceptEdits), anything needing approval is denied.
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import type { Command } from "commander";
import {
	branchExists,
	changeSummary,
	currentBranch,
	git,
	hasTrackedChanges,
	headSha,
	repoRoot,
} from "../core/git.js";
import {
	branchName,
	createWorktree,
	displayPath,
	forgetRun,
	type ItemStatus,
	newRunId,
	type Run,
	type RunItem,
	readRuns,
	removeWorktree,
	samePath,
	saveRun,
	unlockWorktree,
} from "../core/runs.js";
import { StreamReader } from "../core/stream.js";
import { c as pc } from "../utils/colors.js";
import {
	formatCost,
	formatDuration,
	stripControl,
	truncate,
} from "../utils/format.js";
import { ask } from "./doctor-fix.js";
import { cleanRuns, listRuns } from "./run-manage.js";
import { UserError } from "./shared.js";

interface CliOptions {
	n: string;
	budget?: string;
	model?: string;
	maxTurns?: string;
	list?: boolean;
	clean?: boolean;
	json?: boolean;
	yes?: boolean;
}

export function registerRun(program: Command): void {
	program
		.command("run")
		.description(
			"Unattended Claude Code runs, each in its own git worktree, with live cost",
		)
		.argument("[task]", "what Claude should do, in quotes")
		.option(
			"-n <count>",
			`how many runs of the task, side by side (1–${MAX_RUNS})`,
			"1",
		)
		.option(
			"--budget <usd>",
			"total spending cap in US dollars, split across the runs",
		)
		.option(
			"--model <model>",
			"Claude model (alias like sonnet, or a full name)",
		)
		.option("--max-turns <n>", "stop each run after this many turns")
		.option("--list", "show runs cctab started")
		.option("--clean", "remove finished worktrees that hold nothing unmerged")
		.option("--json", "with --list: machine-readable output")
		.option("-y, --yes", "don't ask before starting or cleaning")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab run "fix the flaky login test" --budget 2
  $ cctab run "try three ways to speed up the search query" -n 3 --budget 6
  $ cctab run --list
  $ cctab run --clean
  $ cctab run --yes -- "-v is ignored by the parser, fix it"   (a task starting with - goes after --)

Each run starts from your current commit in a new worktree next to the repo
(<repo>.cctab/<run>-<n>) on a new branch (cctab/<run>-<n>). Runs may edit files in their own
worktree; anything else that needs approval is denied. Gitignored files (like .env) and
installed dependencies are not copied into the worktree.

--clean never touches a worktree that is running, has uncommitted changes, or has work
your branch doesn't have, and never one cctab didn't create.`,
		)
		.action(async (task: string | undefined, opts: CliOptions) => {
			if (opts.list) return listRuns(process.stdout, opts.json);
			if (opts.clean) return cleanRuns(process.stdout, opts.yes);
			const num = (v: string | undefined, name: string) => {
				if (v === undefined) return undefined;
				const x = Number(v);
				if (!Number.isFinite(x))
					throw new UserError(`${name} must be a number.`);
				return x;
			};
			const maxTurns = num(opts.maxTurns, "--max-turns");
			if (
				maxTurns !== undefined &&
				!(Number.isInteger(maxTurns) && maxTurns > 0)
			)
				throw new UserError("--max-turns must be a whole number above 0.");
			const run = await startRun({
				task: task ?? "",
				n: num(opts.n, "-n") ?? 1,
				budget: num(opts.budget, "--budget"),
				model: opts.model,
				maxTurns,
				yes: opts.yes,
			});
			if (run.items.some((i) => i.status === "failed")) process.exitCode = 1;
		});
}

export interface RunOptions {
	task: string;
	n: number;
	/** Total budget in USD, split evenly across the runs (each gets --max-budget-usd). */
	budget?: number;
	model?: string;
	maxTurns?: number;
	yes?: boolean;
	cwd?: string;
	out?: NodeJS.WritableStream & { isTTY?: boolean; columns?: number };
}

export const MAX_RUNS = 8;

const readRunsHas = (run: Run) => readRuns().some((r) => r.id === run.id);

export interface ClaudeCommand {
	cmd: string;
	pre: string[];
	/** A Windows .cmd shim (npm install): it can only run through cmd.exe. */
	viaCmd: boolean;
}

/**
 * The claude program. On Windows, spawn without a shell finds only .exe files, so look for
 * claude.exe, then the npm shim claude.cmd, on PATH. CCTAB_CLAUDE_BIN overrides (tests use a
 * .mjs double).
 */
export function resolveClaude(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): ClaudeCommand {
	const bin = env.CCTAB_CLAUDE_BIN;
	if (bin && /\.m?js$/.test(bin))
		return { cmd: process.execPath, pre: [bin], viaCmd: false };
	const isCmd = (f: string) => platform === "win32" && /\.(cmd|bat)$/i.test(f);
	if (bin) return { cmd: bin, pre: [], viaCmd: isCmd(bin) };
	if (platform === "win32") {
		const dirs = (env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
		for (const ext of [".exe", ".cmd"])
			for (const dir of dirs) {
				const f = path.join(dir, `claude${ext}`);
				if (fs.existsSync(f)) return { cmd: f, pre: [], viaCmd: isCmd(f) };
			}
	}
	return { cmd: "claude", pre: [], viaCmd: false };
}

/** Over this length (or through cmd.exe, which can't quote arbitrary text) the task goes on stdin. */
const MAX_ARG_TASK = 8000;
export const STDIN_PROMPT =
	"Carry out the task given in the piped input. Work only in the current folder.";
/** Model names are passed through cmd.exe for npm installs: allow only plain characters. */
const SAFE_TOKEN = /^[A-Za-z0-9._:@[\]-]+$/;

export function taskOnStdin(o: RunOptions, viaCmd: boolean): boolean {
	return viaCmd || o.task.length > MAX_ARG_TASK;
}

export function claudeArgs(
	o: RunOptions,
	sessionId: string,
	stdinTask = false,
): string[] {
	// The positional prompt comes right after -p. A task starting with "-" gets a leading space,
	// so claude reads it as the prompt, not as an option.
	const prompt = stdinTask
		? STDIN_PROMPT
		: o.task.startsWith("-")
			? ` ${o.task}`
			: o.task;
	const args = [
		"-p",
		prompt,
		"--output-format",
		"stream-json",
		"--verbose",
		"--session-id",
		sessionId,
		"--permission-mode",
		"acceptEdits",
		// Anything that would ask for approval is denied instead of waiting for nobody.
		"--permission-prompts",
		"none",
	];
	if (o.budget !== undefined)
		args.push("--max-budget-usd", (o.budget / o.n).toFixed(2));
	if (o.model) args.push("--model", o.model);
	if (o.maxTurns !== undefined) args.push("--max-turns", String(o.maxTurns));
	return args;
}

const STATUS_COLOR: Record<ItemStatus, (s: string) => string> = {
	starting: pc.dim,
	running: pc.cyan,
	done: pc.green,
	failed: pc.red,
	stopped: pc.yellow,
	"over-budget": pc.yellow,
};

export interface Live {
	item: RunItem;
	reader: StreamReader;
	child: ChildProcess | null;
	stderr: string[];
	exited: Promise<void>;
}

export async function startRun(o: RunOptions): Promise<Run> {
	const out = o.out ?? process.stdout;
	const cwd = o.cwd ?? process.cwd();
	if (!o.task.trim())
		throw new UserError(
			'Give the task in quotes: cctab run "fix the flaky login test"',
		);
	if (!Number.isInteger(o.n) || o.n < 1 || o.n > MAX_RUNS)
		throw new UserError(`-n must be a whole number from 1 to ${MAX_RUNS}.`);
	if (o.budget !== undefined && !(o.budget > 0))
		throw new UserError("--budget must be more than 0 (US dollars).");
	if (o.model !== undefined && !SAFE_TOKEN.test(o.model))
		throw new UserError(`--model: "${o.model}" isn't a model name.`);
	if (Buffer.byteLength(o.task) > 9 * 1024 * 1024)
		throw new UserError(
			"The task is too long (Claude Code reads at most 10 MB).",
		);
	const repo = repoRoot(cwd);
	if (!repo)
		throw new UserError(
			"cctab run works inside a git repository: each run gets its own worktree.",
		);
	// A home folder kept in git (dotfiles) is not a project: a worktree would copy all of it.
	if (samePath(repo, os.homedir()))
		throw new UserError(
			`The repository here is your home folder (${repo}). Run cctab run inside a project repository.`,
		);
	let baseSha: string;
	try {
		baseSha = headSha(repo);
	} catch {
		throw new UserError(
			"This repository has no commits yet: runs start from a commit.",
		);
	}

	const run: Run = {
		id: newRunId(),
		repo,
		task: o.task,
		createdAt: Date.now(),
		baseBranch: currentBranch(repo),
		baseSha,
		budgetUSD: o.budget ?? null,
		pid: process.pid,
		items: [],
	};
	const base = `${run.baseBranch ?? "detached HEAD"} @ ${run.baseSha.slice(0, 8)}`;
	const lines = [
		`${pc.bold("cctab run")} ${pc.dim(run.id)}: ${o.n} unattended Claude Code run${o.n === 1 ? "" : "s"} of`,
		`  ${truncate(stripControl(o.task).replace(/\s+/g, " "), 100)}`,
		`  from ${base}, each in a new worktree next to the repo (${pc.dim(`${displayPath(`${repo}.cctab`, cwd)}/`)})`,
		`  They may edit files in their own worktree; anything else that needs approval is denied.`,
		o.budget !== undefined
			? `  Budget ${formatCost(o.budget)} in all (${formatCost(o.budget / o.n)} per run; Claude Code may overshoot a little).`
			: `  ${pc.yellow("No budget:")} runs stop when done. Add --budget <usd> to cap spending.`,
	];
	if (hasTrackedChanges(repo))
		lines.push(
			`  ${pc.yellow("Note:")} uncommitted changes in ${repo} are not included (runs start from the commit).`,
		);
	out.write(`${lines.join("\n")}\n`);
	if (!o.yes) {
		if (!process.stdin.isTTY)
			throw new UserError("Add --yes to start without a prompt.");
		if (!(await ask("Start?"))) {
			out.write("Nothing started.\n");
			return run;
		}
	}

	// All worktrees first: if one can't be made, nothing has started yet, and the fresh ones
	// (untouched, at the base commit) are removed again.
	saveRun(run);
	try {
		for (let n = 1; n <= o.n; n++) {
			const wt = createWorktree(run, n);
			run.items.push({
				n,
				...wt,
				sessionId: crypto.randomUUID(),
				status: "starting",
				costUSD: 0,
				turns: 0,
				startedAt: Date.now(),
			});
			saveRun(run);
		}
	} catch (err) {
		for (const item of run.items) {
			try {
				removeWorktree(run, item, true);
			} catch {
				// Left in place; --clean will look at it.
			}
		}
		// git may have made the failed one's branch before failing: still at the base commit, so
		// "git branch -d" (never -D) can remove it.
		const failed = branchName(run.id, run.items.length + 1);
		if (branchExists(repo, failed)) {
			try {
				git(repo, ["branch", "-d", failed]);
			} catch {
				// Kept; harmless.
			}
		}
		if (readRunsHas(run)) forgetRun(run.id);
		throw new UserError(
			`Couldn't create worktree #${run.items.length + 1}; nothing was started. ${(err as Error).message.split("\n")[0]}`,
		);
	}
	const claude = resolveClaude();
	const live = run.items.map((item) => launch(o, item, claude));
	saveRun(run); // with the claude pids

	const table = new LiveTable(out, live);
	let stopping = false;
	const onSigint = () => {
		if (!stopping) {
			stopping = true;
			table.note(
				`${pc.yellow("Stopping:")} each run ends its current step. Ctrl+C again to end them now.`,
			);
			// The terminal sends Ctrl+C to the runs too (same process group / console): no need
			// to forward it, and a second SIGINT would make Claude Code quit at once.
		} else for (const l of live) l.child?.kill();
	};
	process.on("SIGINT", onSigint);

	const timer = setInterval(() => table.draw(), 500);
	try {
		await Promise.all(
			live.map((l) =>
				l.exited.then(() => {
					finish(run, l, stopping);
					saveRun(run);
				}),
			),
		);
	} finally {
		clearInterval(timer);
		process.off("SIGINT", onSigint);
	}
	table.draw(true);
	summary(out, run, live);
	return run;
}

function launch(o: RunOptions, item: RunItem, claude: ClaudeCommand): Live {
	const reader = new StreamReader();
	const stderr: string[] = [];
	const stdinTask = taskOnStdin(o, claude.viaCmd);
	const args = [...claude.pre, ...claudeArgs(o, item.sessionId, stdinTask)];
	let child: ChildProcess | null = null;
	const exited = new Promise<void>((resolve) => {
		try {
			// No windowsHide: a hidden child gets its own console and never sees Ctrl+C.
			const opts = {
				cwd: item.path,
				stdio: [stdinTask ? "pipe" : "ignore", "pipe", "pipe"] as (
					| "pipe"
					| "ignore"
				)[],
			};
			child = claude.viaCmd
				? // Every argument here is a fixed flag, a uuid, a number, a checked model name or
					// STDIN_PROMPT: none holds cmd.exe metacharacters. The task itself goes on stdin.
					spawn(
						"cmd.exe",
						[
							"/d",
							"/s",
							"/c",
							`"${[`"${claude.cmd}"`, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(" ")}"`,
						],
						{ ...opts, windowsVerbatimArguments: true },
					)
				: spawn(claude.cmd, args, opts);
		} catch (err) {
			stderr.push((err as Error).message);
			resolve();
			return;
		}
		item.status = "running";
		const c = child as ChildProcess;
		item.pid = c.pid;
		if (stdinTask && c.stdin) {
			c.stdin.on("error", () => {}); // claude may exit before reading it all
			c.stdin.end(o.task);
		}
		readline
			.createInterface({ input: c.stdout as NodeJS.ReadableStream })
			.on("line", (line) => {
				if (reader.push(line)) {
					item.costUSD = reader.state.costUSD;
					item.turns = reader.state.turns ?? reader.state.responses;
				}
			});
		readline
			.createInterface({ input: c.stderr as NodeJS.ReadableStream })
			.on("line", (line) => {
				stderr.push(line);
				if (stderr.length > 20) stderr.shift();
			});
		c.on("error", (err) => {
			stderr.push(
				(err as NodeJS.ErrnoException).code === "ENOENT"
					? "Claude Code (claude) wasn't found. Install it, or check that it is on PATH."
					: err.message,
			);
			resolve();
		});
		c.on("close", () => resolve());
	});
	return { item, reader, child, stderr, exited };
}

function finish(run: Run, l: Live, stopping: boolean): void {
	const { item, reader, stderr } = l;
	const s = reader.state;
	item.endedAt = Date.now();
	item.costUSD = s.costUSD;
	if (s.turns !== null) item.turns = s.turns;
	if (s.done) {
		item.result = s.isError
			? stripControl(s.resultText ?? s.result ?? "error").slice(0, 300)
			: (s.result ?? undefined);
		// Claude Code reports some errors (login, API) as subtype "success" with is_error.
		item.status =
			s.result === "error_max_budget_usd"
				? "over-budget"
				: s.isError
					? "failed"
					: "done";
	} else {
		item.status = stopping ? "stopped" : "failed";
		const last = stderr.filter((x) => x.trim()).at(-1);
		if (last) item.result = stripControl(last).slice(0, 300);
	}
	try {
		unlockWorktree(run, item.path);
	} catch {
		// The lock stays; clean treats it as stale once this process is gone.
	}
}

export class LiveTable {
	private drawn = 0;
	constructor(
		private out: NodeJS.WritableStream & { isTTY?: boolean; columns?: number },
		private live: Live[],
	) {}

	private shown = new Map<number, string>();

	/** A message under the table that the next redraw must not erase: the table restarts below it. */
	note(text: string): void {
		// "^C" from the terminal sits at the cursor: start on a fresh line.
		this.out.write(`\n${text}\n`);
		this.drawn = 0;
	}

	draw(final = false): void {
		const rows = this.live.map((l) => this.row(l));
		if (this.out.isTTY) {
			if (this.drawn) this.out.write(`\x1b[${this.drawn}A\x1b[0J`);
			this.out.write(`${rows.join("\n")}\n`);
			this.drawn = rows.length;
			return;
		}
		// Not a terminal (piped, CI): print a run's line only when its status changes.
		this.live.forEach((l, i) => {
			const key = l.item.status;
			if (
				this.shown.get(l.item.n) !== key ||
				(final && !this.shown.has(-l.item.n))
			) {
				if (final) this.shown.set(-l.item.n, "");
				this.shown.set(l.item.n, key);
				this.out.write(`${rows[i]}\n`);
			}
		});
	}

	private row(l: Live): string {
		const it = l.item;
		const status = STATUS_COLOR[it.status](it.status.padEnd(11));
		const doing =
			it.status === "running"
				? l.reader.state.lastTool
					? `using ${l.reader.state.lastTool}`
					: "thinking"
				: "";
		const took = formatDuration((it.endedAt ?? Date.now()) - it.startedAt);
		const width = Math.max(60, (this.out.columns ?? 100) - 1);
		return truncate(
			`  #${it.n}  ${status} ${formatCost(it.costUSD).padStart(7)}  ${took.padEnd(9)} ${pc.dim(it.branch)}  ${doing}`,
			width,
		);
	}
}

function summary(out: NodeJS.WritableStream, run: Run, live: Live[]): void {
	const total = run.items.reduce((a, i) => a + i.costUSD, 0);
	const lines = [
		"",
		`${pc.bold("Done.")} Total ${formatCost(total)} ${pc.dim("(Claude Code's own estimate)")}`,
		"",
	];
	for (const { item } of live) {
		lines.push(
			`  #${item.n} ${item.status}: ${changeSummary(item.path, run.baseSha)}`,
		);
		if (item.status === "failed" && item.result)
			lines.push(`     ${pc.dim(item.result)}`);
		lines.push(
			`     ${pc.dim(`cd "${displayPath(item.path)}"  ·  claude --resume ${item.sessionId}`)}`,
		);
	}
	lines.push(
		"",
		`Review the branches (${run.items.map((i) => i.branch).join(", ")}), merge what you want, then`,
		`${pc.bold("cctab run --clean")} removes finished worktrees that hold nothing unmerged.`,
	);
	out.write(`${lines.join("\n")}\n`);
}
