// What `cctab run` started, and the rules for cleaning up after it.
//
// The user's rule: nothing may break a worktree that is in the middle of work. So:
// - cctab only ever touches worktrees it created and recorded here;
// - every name is new (never reused), and a running worktree is `git worktree lock`ed;
// - clean removes a worktree only when nothing runs in it, it has no uncommitted changes, and its
//   branch has no commits the base doesn't have. Everything else is kept, with the reason.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	branchExists,
	changedFiles,
	commitsAhead,
	git,
	ignoredFiles,
	listWorktrees,
	type Worktree,
} from "./git.js";
import { configDir } from "./paths.js";

export type ItemStatus =
	| "starting"
	| "running"
	| "done"
	| "failed"
	| "stopped"
	| "over-budget";

export interface RunItem {
	n: number;
	path: string;
	branch: string;
	sessionId: string;
	status: ItemStatus;
	costUSD: number;
	turns: number;
	startedAt: number;
	endedAt?: number;
	/** Claude Code's result subtype (success, error_max_budget_usd, …) or our own error text. */
	result?: string;
	/** The claude process: it can outlive cctab (crash, closed terminal), so clean checks it too. */
	pid?: number;
}

/**
 * Is anything still working in this item's worktree? Only an unfinished item can be: once a run
 * has ended, its pid may belong to another program. An unfinished one is alive while cctab or
 * its claude process is (claude can outlive cctab: crash, closed terminal).
 */
export function itemAlive(run: Run, item: RunItem): boolean {
	if (item.status !== "running" && item.status !== "starting") return false;
	return isAlive(run.pid) || (item.pid !== undefined && isAlive(item.pid));
}

export interface Run {
	id: string;
	repo: string;
	task: string;
	createdAt: number;
	/** Branch checked out when the run started (null when detached). */
	baseBranch: string | null;
	baseSha: string;
	budgetUSD: number | null;
	/** cctab's own process: its pid is in the worktree lock while the run is live. */
	pid: number;
	items: RunItem[];
}

// One file per run (<config>/runs/<id>.json): cctab processes running side by side each write
// only their own run, so none can overwrite another's record.
const runsDir = () => path.join(configDir(), "runs");
const runFile = (id: string) => path.join(runsDir(), `${id}.json`);

export function readRuns(): Run[] {
	let names: string[];
	try {
		names = fs.readdirSync(runsDir());
	} catch {
		return [];
	}
	const out: Run[] = [];
	for (const name of names) {
		if (!/^[0-9a-f]+\.json$/.test(name)) continue;
		try {
			const r = JSON.parse(
				fs.readFileSync(path.join(runsDir(), name), "utf8"),
			) as Run;
			if (r && typeof r.id === "string" && Array.isArray(r.items)) out.push(r);
		} catch {
			// Half-written or damaged: skip it rather than fail every command.
		}
	}
	return out;
}

export function saveRun(run: Run): void {
	fs.mkdirSync(runsDir(), { recursive: true });
	const file = runFile(run.id);
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(run, null, 2)}\n`);
	fs.renameSync(tmp, file);
}

export function forgetRun(id: string): void {
	fs.rmSync(runFile(id), { force: true });
}

export const newRunId = () => crypto.randomBytes(3).toString("hex");

/** Worktrees live next to the repo, never inside it: <parent>/<repo>.cctab/<run>-<n>. */
export const worktreePath = (repo: string, runId: string, n: number) =>
	path.join(
		path.dirname(repo),
		`${path.basename(repo)}.cctab`,
		`${runId}-${n}`,
	);
export const branchName = (runId: string, n: number) => `cctab/${runId}-${n}`;

export const lockReason = (run: Pick<Run, "id" | "pid">) =>
	`cctab run ${run.id} (pid ${run.pid})`;

/**
 * A new worktree on a new branch at the base commit, locked while the run is live.
 * Refuses (throws) rather than reuse anything that already exists.
 */
export function createWorktree(
	run: Run,
	n: number,
): { path: string; branch: string } {
	const wt = worktreePath(run.repo, run.id, n);
	const branch = branchName(run.id, n);
	if (fs.existsSync(wt))
		throw new Error(`${wt} already exists; cctab never reuses a folder.`);
	if (branchExists(run.repo, branch))
		throw new Error(
			`Branch ${branch} already exists; cctab never reuses a branch.`,
		);
	git(run.repo, ["worktree", "add", "-b", branch, wt, run.baseSha]);
	git(run.repo, ["worktree", "lock", "--reason", lockReason(run), wt]);
	return { path: wt, branch };
}

/** Lifts our own lock once the run has ended. Never touches a lock that isn't ours. */
export function unlockWorktree(run: Run, wt: string): void {
	const w = listWorktrees(run.repo).find((x) => samePath(x.path, wt));
	if (w?.locked === lockReason(run)) git(run.repo, ["worktree", "unlock", wt]);
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** The on-disk spelling of a path (Windows 8.3 short names like AHMEDE~1 expanded). */
function canonical(p: string): string {
	let full = path.resolve(p);
	try {
		full = fs.realpathSync.native(full);
	} catch {
		// Gone already: compare as given.
	}
	const slashed = full.replace(/\\/g, "/");
	// Windows and macOS file names are case-insensitive; Linux ones are not.
	return process.platform === "linux" ? slashed : slashed.toLowerCase();
}
export const samePath = (a: string, b: string) => canonical(a) === canonical(b);

export type Verdict =
	| { action: "remove"; staleLock: boolean }
	| { action: "forget"; reason: string }
	| { action: "keep"; reason: string };

/** May clean remove this worktree? Only a definite yes removes; any doubt keeps it. */
export function cleanVerdict(
	run: Run,
	item: RunItem,
	worktrees: Worktree[] = listWorktrees(run.repo),
): Verdict {
	const w = worktrees.find((x) => samePath(x.path, item.path));
	if (!w) return { action: "forget", reason: "the worktree is already gone" };
	if (itemAlive(run, item)) return { action: "keep", reason: "still running" };
	let staleLock = false;
	if (w.locked !== null) {
		if (w.locked !== lockReason(run))
			return {
				action: "keep",
				reason: "locked by something other than this run",
			};
		// Our lock is held while cctab is live (it lifts it per run as each one ends).
		if (isAlive(run.pid)) return { action: "keep", reason: "still running" };
		staleLock = true; // our lock, but cctab is gone (crash, closed terminal)
	}
	if (w.branch !== item.branch)
		return {
			action: "keep",
			reason: `it is on another branch now (${w.branch ?? "detached"})`,
		};
	let dirty: string[];
	let ignored: string[];
	let ahead: number;
	try {
		dirty = changedFiles(item.path);
		// git worktree remove deletes gitignored files without asking (reports, logs, .env).
		ignored = ignoredFiles(item.path);
		const base =
			run.baseBranch && branchExists(run.repo, run.baseBranch)
				? run.baseBranch
				: run.baseSha;
		ahead = commitsAhead(run.repo, base, item.branch);
	} catch (err) {
		return {
			action: "keep",
			reason: `git couldn't check it (${(err as Error).message.split("\n")[0]})`,
		};
	}
	if (dirty.length > 0)
		return {
			action: "keep",
			reason: `${dirty.length} uncommitted change${dirty.length === 1 ? "" : "s"}`,
		};
	if (ignored.length > 0)
		return {
			action: "keep",
			reason: `${ignored.length} gitignored file${ignored.length === 1 ? "" : "s"} or folder${ignored.length === 1 ? "" : "s"} (e.g. ${ignored[0]}) that removing would delete`,
		};
	if (ahead > 0)
		return {
			action: "keep",
			reason: `${ahead} commit${ahead === 1 ? "" : "s"} not in ${run.baseBranch ?? run.baseSha.slice(0, 8)}`,
		};
	return { action: "remove", staleLock };
}

/**
 * Carries out a "remove" verdict without --force: git itself refuses if anything changed meanwhile.
 * Returns false when the branch was kept (git branch -d refused).
 */
export function removeWorktree(
	run: Run,
	item: RunItem,
	staleLock: boolean,
): boolean {
	if (staleLock) git(run.repo, ["worktree", "unlock", item.path]);
	git(run.repo, ["worktree", "remove", item.path]);
	if (!branchExists(run.repo, item.branch)) return true;
	try {
		// -d (not -D): git refuses to delete a branch with unmerged commits.
		git(run.repo, ["branch", "-d", item.branch]);
		return true;
	} catch {
		return false;
	}
}

/**
 * A worktree path as the user should see it: relative to the current folder when that is short
 * (`../shop-api.cctab/1a2b3c-1`), otherwise absolute. Both sides are resolved to their on-disk
 * spelling first (git prints long paths; Windows may hand us 8.3 or substituted-drive ones).
 */
export function displayPath(p: string, cwd: string = process.cwd()): string {
	const real = (x: string) => {
		try {
			return fs.realpathSync.native(x);
		} catch {
			return path.resolve(x);
		}
	};
	let target = path.resolve(p);
	try {
		target = fs.realpathSync.native(target);
	} catch {
		// Doesn't exist (yet or any more): keep it as given.
	}
	const rel = path.relative(real(cwd), target);
	if (!rel || path.isAbsolute(rel)) return p;
	const ups = rel.split(/[\\/]/).filter((s) => s === "..").length;
	return ups <= 2 ? rel : p;
}
