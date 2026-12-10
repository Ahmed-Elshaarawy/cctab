import fs from "node:fs";
import type { Database } from "../utils/sqlite.js";
import {
	countLine,
	emptyStats,
	type ParseStats,
	parseLine,
	readLines,
} from "./parser.js";
import { eventCost } from "./pricing.js";
import { reconcileSessions } from "./reconcile.js";
import type { LogFile, ToolUse } from "./types.js";

export interface IndexResult {
	filesSeen: number;
	filesRead: number;
	newEvents: number;
	stats: ParseStats;
	durationMs: number;
}

export interface IndexOptions {
	onProgress?: (done: number, total: number) => void;
}

/**
 * Brings the index up to date with the given log files. Only new bytes are read:
 * unchanged files (same size + mtime) are skipped, grown files resume at the saved offset,
 * shrunk/rewritten files are re-read from the start. Events of files that disappear
 * (Claude Code deletes old transcripts) are kept on purpose, preserving history.
 */
export async function updateIndex(
	db: Database,
	files: LogFile[],
	opts: IndexOptions = {},
): Promise<IndexResult> {
	const started = performance.now();
	const stats = emptyStats();
	let filesRead = 0;
	let newEvents = 0;

	const getFile = db.prepare(
		"SELECT id, size, mtime_ms, offset, invalid_lines FROM files WHERE path = ?",
	);
	const upsertFile = db.prepare(`
		INSERT INTO files (path, session_id, project_dir, is_subagent, size, mtime_ms, offset, invalid_lines)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
			offset = excluded.offset, invalid_lines = excluded.invalid_lines
		RETURNING id`);
	const deleteFileEvents = db.prepare("DELETE FROM events WHERE file_id = ?");
	const deleteFilePrompts = db.prepare("DELETE FROM prompts WHERE file_id = ?");
	const deleteFileUses = db.prepare("DELETE FROM tool_uses WHERE file_id = ?");
	const insertUse = db.prepare(
		"INSERT OR IGNORE INTO tool_uses (file_id, id, kind, name, session_id, ts) VALUES (?, ?, ?, ?, ?, ?)",
	);
	const addUses = (fileId: number, uses: ToolUse[]) => {
		for (const u of uses)
			insertUse.run(fileId, u.id, u.kind, u.name, u.sessionId, u.timestamp);
	};
	const insertPrompt = db.prepare(
		"INSERT OR IGNORE INTO prompts (uuid, file_id, session_id, ts, cwd, git_branch, is_sidechain) VALUES (?, ?, ?, ?, ?, ?, ?)",
	);
	const insertEvent = db.prepare(`
		INSERT OR IGNORE INTO events (key, file_id, session_id, ts, model, project, project_dir, git_branch,
			is_sidechain, input, output, cw5m, cw1h, cr, web, fast, cost)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
	const setTitle = db.prepare(
		"INSERT INTO sessions (session_id, title) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET title = excluded.title",
	);
	// Totals only grow within a process; keep the largest in case records arrive out of order.
	const setReported = db.prepare(`
		INSERT INTO reported (session_id, start_time, model, cost, input, output, cw5m, cw1h, cr, web)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (session_id, start_time, model) DO UPDATE SET cost = excluded.cost,
			input = excluded.input, output = excluded.output, cw5m = excluded.cw5m, cw1h = excluded.cw1h,
			cr = excluded.cr, web = excluded.web
		WHERE excluded.cost >= reported.cost`);
	const touched = new Set<string>();

	for (const [i, file] of files.entries()) {
		opts.onProgress?.(i, files.length);
		let st: fs.Stats;
		try {
			st = fs.statSync(file.path);
		} catch {
			continue; // vanished between discovery and now
		}
		const row = getFile.get(file.path) as
			| {
					id: number;
					size: number;
					mtime_ms: number;
					offset: number;
					invalid_lines: number;
			  }
			| undefined;
		if (row && row.size === st.size && row.mtime_ms === st.mtimeMs) continue;

		filesRead++;
		touched.add(file.sessionId);
		const rewritten = row !== undefined && st.size < row.offset;
		let start = row && !rewritten ? row.offset : 0;
		let invalid = row && !rewritten ? row.invalid_lines : 0;

		db.exec("BEGIN IMMEDIATE");
		try {
			// Make sure the file row exists so events can reference its id.
			const { id } = upsertFile.get(
				file.path,
				file.sessionId,
				file.projectDir,
				file.isSubagent ? 1 : 0,
				row?.size ?? -1,
				row?.mtime_ms ?? -1,
				start,
				invalid,
			) as { id: number };
			if (rewritten) {
				deleteFileEvents.run(id);
				deleteFilePrompts.run(id);
				deleteFileUses.run(id);
			}

			for await (const { line, end } of readLines(file.path, start)) {
				start = end;
				const p = parseLine(line, file);
				countLine(stats, p);
				if (p.kind === "usage") {
					const e = p.event;
					const r = insertEvent.run(
						e.key,
						id,
						e.sessionId,
						e.timestamp,
						e.model,
						e.project,
						e.projectDir,
						e.gitBranch,
						e.isSidechain ? 1 : 0,
						e.inputTokens,
						e.outputTokens,
						e.cacheWrite5mTokens,
						e.cacheWrite1hTokens,
						e.cacheReadTokens,
						e.webSearchRequests,
						e.fast ? 1 : 0,
						eventCost(e),
					);
					newEvents += Number(r.changes);
					addUses(id, p.uses);
				} else if (p.kind === "uses") {
					addUses(id, p.uses);
				} else if (p.kind === "prompt") {
					const q = p.prompt;
					insertPrompt.run(
						q.uuid,
						id,
						q.sessionId,
						q.timestamp,
						q.cwd,
						q.gitBranch,
						q.isSidechain ? 1 : 0,
					);
				} else if (p.kind === "title") {
					setTitle.run(p.sessionId, p.title);
				} else if (p.kind === "cost-state") {
					for (const r of p.reported) {
						touched.add(r.sessionId);
						setReported.run(
							r.sessionId,
							r.startTime,
							r.model,
							r.cost,
							r.inputTokens,
							r.outputTokens,
							r.cacheWrite5mTokens,
							r.cacheWrite1hTokens,
							r.cacheReadTokens,
							r.webSearchRequests,
						);
					}
				} else if (p.kind === "invalid") {
					invalid++;
				}
			}
			upsertFile.get(
				file.path,
				file.sessionId,
				file.projectDir,
				file.isSubagent ? 1 : 0,
				st.size,
				st.mtimeMs,
				start,
				invalid,
			);
			db.exec("COMMIT");
		} catch (err) {
			db.exec("ROLLBACK");
			throw err;
		}
	}
	if (touched.size > 0) {
		db.exec("BEGIN IMMEDIATE");
		try {
			reconcileSessions(db, touched);
			db.exec("COMMIT");
		} catch (err) {
			db.exec("ROLLBACK");
			throw err;
		}
	}
	opts.onProgress?.(files.length, files.length);
	return {
		filesSeen: files.length,
		filesRead,
		newEvents,
		stats,
		durationMs: performance.now() - started,
	};
}

/** Total skipped (unreadable) lines across all indexed files, for --verbose. */
export function totalInvalidLines(db: Database): number {
	const row = db
		.prepare("SELECT COALESCE(SUM(invalid_lines), 0) AS n FROM files")
		.get() as { n: number };
	return row.n;
}
