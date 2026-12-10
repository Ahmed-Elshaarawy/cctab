import fs from "node:fs";
import { defaultDbPath, LAST_FULL_INDEX, openDb, setMeta } from "../core/db.js";
import { discoverLogFiles } from "../core/discover.js";
import {
	type IndexResult,
	totalInvalidLines,
	updateIndex,
} from "../core/indexer.js";
import { resolveClaudeDir } from "../core/paths.js";
import { cErr as pc } from "../utils/colors.js";
import type { Database } from "../utils/sqlite.js";

export interface IndexOptions {
	claudeDir?: string;
	verbose?: boolean;
	/** Suppress progress output (e.g. --json or background runs). */
	quiet?: boolean;
}

export interface LoadedIndex {
	db: Database;
	claudeDir: string;
	result: IndexResult;
}

let freshnessMs = 0;
const lastUpdate = new Map<string, { at: number; result: IndexResult }>();

/**
 * A long-running process (cctab ui) can skip re-scanning the logs when it updated the index
 * less than `ms` ago. The CLI keeps the default 0: always up to date.
 */
export function setIndexFreshness(ms: number): void {
	freshnessMs = ms;
}

/** Opens the index and brings it up to date. Prints progress on stderr for long runs. */
export async function loadIndex(opts: IndexOptions): Promise<LoadedIndex> {
	const claudeDir = resolveClaudeDir(opts.claudeDir);
	if (!fs.existsSync(claudeDir)) {
		throw new UserError(
			`Claude Code data folder not found: ${claudeDir}\nUse --claude-dir <path> or set CLAUDE_CONFIG_DIR.`,
		);
	}
	const dbPath = defaultDbPath(claudeDir);
	const firstRun = !fs.existsSync(dbPath);
	const db = openDb(dbPath);
	const recent = lastUpdate.get(dbPath);
	if (recent && Date.now() - recent.at < freshnessMs)
		return { db, claudeDir, result: recent.result };
	const files = discoverLogFiles(claudeDir);

	const showProgress = !opts.quiet && process.stderr.isTTY && files.length > 20;
	let lastDraw = 0;
	const result = await updateIndex(db, files, {
		onProgress: showProgress
			? (done, total) => {
					const now = Date.now();
					if (now - lastDraw < 80 && done < total) return;
					lastDraw = now;
					const label = firstRun
						? "Building usage index (first run only)"
						: "Updating usage index";
					process.stderr.write(
						`\r${pc.dim(`${label}… ${done}/${total} files`)}`,
					);
				}
			: undefined,
	});
	if (showProgress) process.stderr.write("\r\x1b[2K");
	setMeta(db, LAST_FULL_INDEX, String(Date.now()));
	if (freshnessMs > 0) lastUpdate.set(dbPath, { at: Date.now(), result });

	if (opts.verbose) {
		const skipped = totalInvalidLines(db);
		const reasons = Object.entries(result.stats.invalidReasons)
			.map(([r, n]) => `${n} ${r}`)
			.join(", ");
		process.stderr.write(
			pc.dim(
				`claude dir: ${claudeDir}\nindex: ${dbPath}\n` +
					`scanned ${result.filesSeen} files, read ${result.filesRead}, ${result.newEvents} new responses in ${Math.round(result.durationMs)} ms\n` +
					`skipped ${skipped} unreadable lines in total${reasons ? ` (this run: ${reasons})` : ""}\n`,
			),
		);
	}
	return { db, claudeDir, result };
}

/** An expected failure: printed without a stack trace. */
export class UserError extends Error {}

/** Width available for tables: terminal columns on a TTY, unlimited when piped. */
export function outputWidth(): number {
	if (!process.stdout.isTTY) return Number.POSITIVE_INFINITY;
	return process.stdout.columns || Number(process.env.COLUMNS) || 80;
}
