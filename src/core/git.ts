// Git for `cctab run`. Every call goes through execFile (no shell): paths and branch names are
// arguments, never command text.
import { execFileSync } from "node:child_process";

export class GitError extends Error {}

export function git(cwd: string, args: string[]): string {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		}).trimEnd();
	} catch (err) {
		const e = err as { stderr?: string; message: string };
		throw new GitError((e.stderr || e.message).trim());
	}
}

/** The repository's top folder, or null outside a git repository. */
export function repoRoot(cwd: string): string | null {
	try {
		return git(cwd, ["rev-parse", "--show-toplevel"]);
	} catch {
		return null;
	}
}

export interface Worktree {
	path: string;
	head: string | null;
	/** refs/heads/… without the prefix; null when detached. */
	branch: string | null;
	/** The lock reason ("" when locked without one), or null when not locked. */
	locked: string | null;
}

export function listWorktrees(root: string): Worktree[] {
	const out: Worktree[] = [];
	let cur: Worktree | null = null;
	for (const line of git(root, ["worktree", "list", "--porcelain"]).split(
		"\n",
	)) {
		if (line.startsWith("worktree ")) {
			cur = { path: line.slice(9), head: null, branch: null, locked: null };
			out.push(cur);
		} else if (!cur) continue;
		else if (line.startsWith("HEAD ")) cur.head = line.slice(5);
		else if (line.startsWith("branch "))
			cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
		else if (line === "locked") cur.locked = "";
		else if (line.startsWith("locked ")) cur.locked = line.slice(7);
	}
	return out;
}

/** The checked-out branch, or null when detached. */
export function currentBranch(cwd: string): string | null {
	try {
		return git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	} catch {
		return null;
	}
}

export const headSha = (cwd: string) => git(cwd, ["rev-parse", "HEAD"]);

/** Uncommitted changes, including untracked files. */
export function changedFiles(cwd: string): string[] {
	const out = git(cwd, ["status", "--porcelain", "--untracked-files=all"]);
	return out ? out.split("\n") : [];
}

/** Changes to tracked files only: fast even in a huge repository (no untracked-file scan). */
export function hasTrackedChanges(cwd: string): boolean {
	return git(cwd, ["status", "--porcelain", "--untracked-files=no"]) !== "";
}

/** Commits on `branch` that `base` doesn't have. */
export function commitsAhead(
	cwd: string,
	base: string,
	branch: string,
): number {
	return Number(git(cwd, ["rev-list", "--count", `${base}..${branch}`]));
}

export function branchExists(cwd: string, branch: string): boolean {
	try {
		git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
		return true;
	} catch {
		return false;
	}
}

/** `git diff --shortstat` of everything the run changed: its commits and its uncommitted work. */
export function changeSummary(worktree: string, baseSha: string): string {
	try {
		// Count untracked files too: diff only sees tracked ones.
		const tracked = git(worktree, ["diff", "--shortstat", baseSha]).trim();
		const untracked = git(worktree, [
			"ls-files",
			"--others",
			"--exclude-standard",
		]);
		const n = untracked ? untracked.split("\n").length : 0;
		return (
			[tracked, n ? `${n} new file${n === 1 ? "" : "s"}` : ""]
				.filter(Boolean)
				.join(", ") || "no changes"
		);
	} catch {
		return "unknown";
	}
}

/** Gitignored files and folders (a folder counts once): git worktree remove deletes them silently. */
export function ignoredFiles(cwd: string): string[] {
	const out = git(cwd, [
		"ls-files",
		"--others",
		"--ignored",
		"--exclude-standard",
		"--directory",
	]);
	return out ? out.split("\n") : [];
}
