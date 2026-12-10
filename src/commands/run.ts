// `cctab run "task"`: unattended Claude Code runs, each in its own new worktree, with live cost.
// Safety (see core/runs.ts): new worktree + branch per run, locked while live, never reused;
// runs may edit files in their worktree only (acceptEdits), anything needing approval is denied.
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import readline from "node:readline";
import type { Command } from "commander";
import {
	changeSummary,
	currentBranch,
	hasTrackedChanges,
	headSha,
	repoRoot,
} from "../core/git.js";
import {
	createWorktree,
	type ItemStatus,
	newRunId,
	type Run,
	type RunItem,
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

/** The claude program, or a test double: CCTAB_CLAUDE_BIN may point at a .js/.mjs script. */
function claudeCommand(): [string, string[]] {
	const bin = process.env.CCTAB_CLAUDE_BIN;
	if (bin && /\.m?js$/.test(bin)) return [process.execPath, [bin]];
	return [bin || "claude", []];
}

export function claudeArgs(o: RunOptions, sessionId: string): string[] {
	const args = [
		"-p",
		o.task,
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

interface Live {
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
		`  from ${base}, each in a new worktree next to the repo (${pc.dim(`${repo}.cctab/`)})`,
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

	saveRun(run);
	const live: Live[] = [];
	for (let n = 1; n <= o.n; n++) {
		const wt = createWorktree(run, n);
		const item: RunItem = {
			n,
			...wt,
			sessionId: crypto.randomUUID(),
			status: "starting",
			costUSD: 0,
			turns: 0,
			startedAt: Date.now(),
		};
		run.items.push(item);
		saveRun(run);
		live.push(launch(o, item));
	}

	let stopping = false;
	const onSigint = () => {
		if (!stopping) {
			stopping = true;
			out.write(
				`\n${pc.yellow("Stopping:")} each run ends its current step. Ctrl+C again to end them now.\n`,
			);
			// On POSIX the terminal already sent SIGINT to the whole group; forward it in case
			// ours came from elsewhere. Windows: Ctrl+C reaches every console process itself, and
			// kill() there would end the run abruptly.
			if (process.platform !== "win32")
				for (const l of live) l.child?.kill("SIGINT");
		} else for (const l of live) l.child?.kill();
	};
	process.on("SIGINT", onSigint);

	const table = new LiveTable(out, live);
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

function launch(o: RunOptions, item: RunItem): Live {
	const reader = new StreamReader();
	const stderr: string[] = [];
	const [cmd, pre] = claudeCommand();
	let child: ChildProcess | null = null;
	const exited = new Promise<void>((resolve) => {
		try {
			child = spawn(cmd, [...pre, ...claudeArgs(o, item.sessionId)], {
				cwd: item.path,
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (err) {
			stderr.push((err as Error).message);
			resolve();
			return;
		}
		item.status = "running";
		const c = child as ChildProcess;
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
		item.result = s.result ?? undefined;
		item.status =
			s.result === "success"
				? "done"
				: s.result === "error_max_budget_usd"
					? "over-budget"
					: "failed";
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

class LiveTable {
	private drawn = 0;
	constructor(
		private out: NodeJS.WritableStream & { isTTY?: boolean; columns?: number },
		private live: Live[],
	) {}

	private shown = new Map<number, string>();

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
			`     ${pc.dim(`cd "${item.path}"  ·  claude --resume ${item.sessionId}`)}`,
		);
	}
	lines.push(
		"",
		`Review the branches (${run.items.map((i) => i.branch).join(", ")}), merge what you want, then`,
		`${pc.bold("cctab run --clean")} removes finished worktrees that hold nothing unmerged.`,
	);
	out.write(`${lines.join("\n")}\n`);
}
