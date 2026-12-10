// Full-text search over prompts and Claude's replies. Opt-in: this index holds conversation
// text, so it lives in its own file (search*.sqlite next to the usage index), is built only by
// `cctab sessions search`, follows Claude Code's own deletions, and is removed by --clear.
// Thinking, tool calls, and tool output are never indexed.
import fs from "node:fs";
import path from "node:path";
import { stripControl as plainText } from "../utils/format.js";
import { type Database, loadSqlite } from "../utils/sqlite.js";
import { cacheDir, indexFileName } from "./paths.js";
import { readTranscriptLines } from "./transcript.js";
import type { LogFile } from "./types.js";

const SEARCH_VERSION = 2;

export const searchDbPath = (claudeDir: string): string =>
	path.join(cacheDir(), indexFileName(claudeDir).replace(/^index/, "search"));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL UNIQUE,
	size INTEGER NOT NULL,
	mtime_ms REAL NOT NULL,
	offset INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
	id INTEGER PRIMARY KEY,
	uuid TEXT NOT NULL,
	file_id INTEGER NOT NULL,
	session_id TEXT NOT NULL,
	ts INTEGER NOT NULL,
	role TEXT NOT NULL,
	sidechain INTEGER NOT NULL,
	text TEXT NOT NULL,
	UNIQUE (session_id, uuid)
);
CREATE INDEX IF NOT EXISTS messages_file ON messages (file_id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
	text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
`;

let fts5: boolean | undefined;
/**
 * Does this Node.js's built-in SQLite have full-text search (FTS5)? Some Node 22 releases ship
 * without it; everything but search works there.
 */
export function hasFullTextSearch(): boolean {
	if (fts5 === undefined) {
		const { DatabaseSync } = loadSqlite();
		const db = new DatabaseSync(":memory:");
		try {
			db.exec("CREATE VIRTUAL TABLE probe USING fts5(x)");
			fts5 = true;
		} catch {
			fts5 = false;
		} finally {
			db.close();
		}
	}
	return fts5;
}

export class NoFullTextSearchError extends Error {
	constructor() {
		super(
			`Search needs full-text search in Node.js's built-in SQLite, and Node.js ${process.version} doesn't have it. Update Node.js (the latest 22.x or 24.x has it); every other cctab command works on this version.`,
		);
	}
}

export function openSearchDb(dbPath: string): Database {
	// Checked first, so no empty index file is left behind.
	if (!hasFullTextSearch()) throw new NoFullTextSearchError();
	fs.mkdirSync(path.dirname(dbPath), { recursive: true });
	const { DatabaseSync } = loadSqlite();
	const db = new DatabaseSync(dbPath);
	db.exec(
		"PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;",
	);
	let version: string | undefined;
	try {
		version = (
			db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as
				| { value: string }
				| undefined
		)?.value;
	} catch {
		version = undefined;
	}
	if (version !== undefined && Number(version) !== SEARCH_VERSION)
		db.exec(
			"DROP TABLE IF EXISTS messages_fts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS files;",
		);
	db.exec(SCHEMA);
	db.prepare(
		"INSERT OR REPLACE INTO meta (key, value) VALUES ('version', ?)",
	).run(String(SEARCH_VERSION));
	return db;
}

export interface SearchUpdate {
	filesRead: number;
	added: number;
	removedFiles: number;
}

/** Brings the search index up to date with the transcripts on disk. */
export async function updateSearchIndex(
	db: Database,
	files: LogFile[],
	onProgress?: (done: number, total: number) => void,
): Promise<SearchUpdate> {
	const getFile = db.prepare(
		"SELECT id, size, mtime_ms, offset FROM files WHERE path = ?",
	);
	const upsertFile = db.prepare(
		`INSERT INTO files (path, size, mtime_ms, offset) VALUES (?, ?, ?, ?)
		ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, offset = excluded.offset
		RETURNING id`,
	);
	const insert = db.prepare(
		"INSERT OR IGNORE INTO messages (uuid, file_id, session_id, ts, role, sidechain, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
	);
	const insertFts = db.prepare(
		"INSERT INTO messages_fts (rowid, text) VALUES (?, ?)",
	);
	const removeFile = (id: number, dropRow: boolean) => {
		db.prepare(
			"INSERT INTO messages_fts (messages_fts, rowid, text) SELECT 'delete', id, text FROM messages WHERE file_id = ?",
		).run(id);
		db.prepare("DELETE FROM messages WHERE file_id = ?").run(id);
		if (dropRow) db.prepare("DELETE FROM files WHERE id = ?").run(id);
	};

	const result: SearchUpdate = { filesRead: 0, added: 0, removedFiles: 0 };
	let removedText = false;
	// Transcripts Claude Code deleted: their text goes too.
	const onDisk = new Set(files.map((f) => f.path));
	const known = db.prepare("SELECT id, path FROM files").all() as {
		id: number;
		path: string;
	}[];
	const gone = known.filter(
		(k) => !onDisk.has(k.path) || !fs.existsSync(k.path),
	);
	if (gone.length > 0) {
		db.exec("BEGIN IMMEDIATE");
		try {
			for (const g of gone) removeFile(g.id, true);
			db.exec("COMMIT");
		} catch (err) {
			db.exec("ROLLBACK");
			throw err;
		}
		result.removedFiles = gone.length;
		removedText = true;
	}

	let done = 0;
	for (const f of files) {
		onProgress?.(done++, files.length);
		let st: fs.Stats;
		try {
			st = fs.statSync(f.path);
		} catch {
			continue;
		}
		const row = getFile.get(f.path) as
			| { id: number; size: number; mtime_ms: number; offset: number }
			| undefined;
		if (row && row.size === st.size && row.mtime_ms === st.mtimeMs) continue;
		const rewritten = row !== undefined && st.size < row.offset;
		const start = row && !rewritten ? row.offset : 0;
		db.exec("BEGIN IMMEDIATE");
		try {
			if (rewritten && row) {
				removeFile(row.id, false);
				removedText = true;
			}
			const id = (upsertFile.get(f.path, -1, -1, start) as { id: number }).id;
			let end = start;
			for await (const chunk of readTranscriptLines(f.path, start)) {
				end = chunk.end;
				for (const e of chunk.entries) {
					if (e.kind !== "prompt" && e.kind !== "text") continue;
					const text = plainText(e.text);
					if (!text.trim()) continue;
					const r = insert.run(
						e.uuid,
						id,
						f.sessionId,
						e.ts,
						e.kind === "prompt" ? "you" : "claude",
						e.sidechain || f.isSubagent ? 1 : 0,
						text,
					);
					if (r.changes > 0) {
						insertFts.run(r.lastInsertRowid, text);
						result.added++;
					}
				}
			}
			// A partial last line isn't consumed: keep size/mtime unset so the file is read again.
			const complete = end === st.size;
			upsertFile.get(
				f.path,
				complete ? st.size : -1,
				complete ? st.mtimeMs : -1,
				end,
			);
			db.exec("COMMIT");
			result.filesRead++;
		} catch (err) {
			db.exec("ROLLBACK");
			throw err;
		}
	}
	onProgress?.(files.length, files.length);
	// FTS5 keeps deleted documents' tokens in its segments until a merge: merge now, so text
	// from deleted transcripts really leaves the file (secure_delete clears the freed pages).
	if (removedText)
		db.exec("INSERT INTO messages_fts (messages_fts) VALUES ('optimize')");
	return result;
}

/**
 * Turns what a user typed into an FTS5 query: every word must appear (any order),
 * the last one may be a prefix. "Quoted phrases" are kept as phrases. Returns null
 * when nothing searchable is left.
 */
export function toFtsQuery(input: string): string | null {
	const terms: string[] = [];
	const re = /"([^"]*)"|(\S+)/g;
	for (const m of input.matchAll(re)) {
		const raw = (m[1] ?? m[2] ?? "").replace(/"/g, "");
		if (!/[\p{L}\p{N}]/u.test(raw)) continue;
		terms.push(`"${raw}"`);
	}
	if (terms.length === 0) return null;
	const last = input.trimEnd().endsWith('"') ? "" : "*";
	terms[terms.length - 1] += last;
	return terms.join(" AND ");
}

export interface SearchHit {
	sessionId: string;
	ts: number;
	role: "you" | "claude";
	sidechain: boolean;
	/** Text around the match; matched words are wrapped in \u0001 … \u0002. */
	snippet: string;
	rank: number;
}

export const MARK_START = "\u0001";
export const MARK_END = "\u0002";

export function searchMessages(
	db: Database,
	query: string,
	opts: {
		from?: number;
		to?: number;
		limit?: number;
		/** Only these sessions (applied before the limit). */
		sessionIds?: string[];
	} = {},
): SearchHit[] {
	const fts = toFtsQuery(query);
	if (!fts) return [];
	const rows = db
		.prepare(
			`SELECT m.session_id AS sessionId, m.ts AS ts, m.role AS role, m.sidechain AS sidechain,
				snippet(messages_fts, 0, '${MARK_START}', '${MARK_END}', '…', 16) AS snippet,
				bm25(messages_fts) AS rank
			FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
			WHERE messages_fts MATCH ? AND m.ts >= ? AND m.ts < ?
				${opts.sessionIds ? "AND m.session_id IN (SELECT value FROM json_each(?))" : ""}
			ORDER BY rank LIMIT ?`,
		)
		.all(
			fts,
			opts.from ?? 0,
			opts.to ?? Number.MAX_SAFE_INTEGER,
			...(opts.sessionIds ? [JSON.stringify(opts.sessionIds)] : []),
			opts.limit ?? 1000,
		) as unknown as (Omit<SearchHit, "sidechain"> & { sidechain: number })[];
	return rows.map((r) => ({
		...r,
		sidechain: r.sidechain === 1,
		snippet: r.snippet.replace(/\s+/g, " ").trim(),
	}));
}
