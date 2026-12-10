import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileState, getMeta, LAST_FULL_INDEX } from "../core/db.js";
import { cacheDir, indexFileName } from "../core/paths.js";
import type { Database } from "../utils/sqlite.js";

/** A full scan of all projects at most this often (picks up other terminals' sessions). */
export const FULL_REFRESH_MS = 5 * 60_000;
/** Never start a background indexer more often than this. */
export const SPAWN_THROTTLE_MS = 10_000;

export type RefreshPlan =
	| { kind: "none" }
	| { kind: "full" }
	| { kind: "file"; path: string };

/**
 * Decides whether the index needs a background refresh. Pure apart from one stat() of the transcript.
 * The statusline never indexes in-process: it must stay fast and can be cancelled at any moment.
 */
export function planRefresh(
	db: Database | null,
	transcriptPath: string | undefined,
	now = Date.now(),
): RefreshPlan {
	if (!db) return { kind: "full" };
	const lastFull = Number(getMeta(db, LAST_FULL_INDEX) ?? 0);
	if (now - lastFull > FULL_REFRESH_MS) return { kind: "full" };
	if (transcriptPath) {
		try {
			const st = fs.statSync(transcriptPath);
			const known = fileState(db, path.resolve(transcriptPath));
			if (!known || known.size !== st.size || known.mtimeMs !== st.mtimeMs)
				return { kind: "file", path: transcriptPath };
		} catch {
			// transcript not readable: nothing to do
		}
	}
	return { kind: "none" };
}

/** Starts `cctab index` detached so it outlives the statusline process. Throttled via a lock file. */
export function startRefresh(
	plan: RefreshPlan,
	claudeDir?: string,
	now = Date.now(),
): boolean {
	if (plan.kind === "none") return false;
	const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
	if (!fs.existsSync(cli)) return false; // running from source (tests)
	const lock = path.join(
		cacheDir(),
		claudeDir ? `refresh-${indexFileName(claudeDir)}.lock` : "refresh.lock",
	);
	try {
		if (now - fs.statSync(lock).mtimeMs < SPAWN_THROTTLE_MS) return false;
	} catch {
		// no lock yet
	}
	try {
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		fs.writeFileSync(lock, String(process.pid));
		const args = [
			cli,
			"index",
			"--quiet",
			...(plan.kind === "file" ? ["--file", plan.path] : []),
			...(claudeDir ? ["--claude-dir", claudeDir] : []),
		];
		spawn(process.execPath, args, {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
		}).unref();
		return true;
	} catch {
		return false;
	}
}
