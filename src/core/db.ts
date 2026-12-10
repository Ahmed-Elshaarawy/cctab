// Index storage and read queries. No zod and no parser imports: the statusline uses this module.
import fs from "node:fs";
import path from "node:path";
import { type Database, loadSqlite } from "../utils/sqlite.js";
import { cacheDir } from "./paths.js";
import type { UsageEvent } from "./types.js";

/** Bump when the schema OR parsing rules change: the cache is then rebuilt from the logs. */
export const SCHEMA_VERSION = 1;

export const defaultDbPath = (): string =>
	path.join(cacheDir(), "index.sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL UNIQUE,
	session_id TEXT NOT NULL,
	project_dir TEXT NOT NULL,
	is_subagent INTEGER NOT NULL,
	size INTEGER NOT NULL,
	mtime_ms REAL NOT NULL,
	offset INTEGER NOT NULL,
	invalid_lines INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
	key TEXT PRIMARY KEY,
	file_id INTEGER NOT NULL,
	session_id TEXT NOT NULL,
	ts INTEGER NOT NULL,
	model TEXT NOT NULL,
	project TEXT NOT NULL,
	project_dir TEXT NOT NULL,
	git_branch TEXT,
	is_sidechain INTEGER NOT NULL,
	input INTEGER NOT NULL,
	output INTEGER NOT NULL,
	cw5m INTEGER NOT NULL,
	cw1h INTEGER NOT NULL,
	cr INTEGER NOT NULL,
	web INTEGER NOT NULL,
	fast INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_session ON events (session_id);
CREATE TABLE IF NOT EXISTS sessions (
	session_id TEXT PRIMARY KEY,
	title TEXT,
	cc_cost REAL
);
`;

/** Opens (creating if needed) the index. Rebuilds it when SCHEMA_VERSION changed. */
export function openDb(dbPath = defaultDbPath()): Database {
	fs.mkdirSync(path.dirname(dbPath), { recursive: true });
	const { DatabaseSync } = loadSqlite();
	const db = new DatabaseSync(dbPath);
	db.exec(
		"PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;",
	);
	const version = readVersion(db);
	if (version !== null && version !== SCHEMA_VERSION) {
		db.exec(
			"DROP TABLE IF EXISTS events; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS sessions;",
		);
	}
	db.exec(SCHEMA);
	db.prepare(
		"INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)",
	).run(String(SCHEMA_VERSION));
	return db;
}

/** Read-only open for the statusline. Returns null if there is no usable index yet. */
export function openDbReadOnly(dbPath = defaultDbPath()): Database | null {
	if (!fs.existsSync(dbPath)) return null;
	try {
		const { DatabaseSync } = loadSqlite();
		const db = new DatabaseSync(dbPath, { readOnly: true });
		db.exec("PRAGMA busy_timeout = 200;");
		if (readVersion(db) !== SCHEMA_VERSION) {
			db.close();
			return null;
		}
		return db;
	} catch {
		return null;
	}
}

function readVersion(db: Database): number | null {
	try {
		const row = db
			.prepare("SELECT value FROM meta WHERE key = 'schema_version'")
			.get() as { value: string } | undefined;
		return row ? Number(row.value) : null;
	} catch {
		return null;
	}
}

export interface EventFilter {
	from: number;
	to: number;
	/** Case-insensitive substring match on the project path or encoded dir. */
	project?: string;
	sessionId?: string;
}

interface EventRow {
	key: string;
	session_id: string;
	ts: number;
	model: string;
	project: string;
	project_dir: string;
	git_branch: string | null;
	is_sidechain: number;
	input: number;
	output: number;
	cw5m: number;
	cw1h: number;
	cr: number;
	web: number;
	fast: number;
}

export function queryEvents(db: Database, f: EventFilter): UsageEvent[] {
	const where = ["ts >= ?", "ts < ?"];
	const params: (string | number)[] = [
		f.from,
		Math.min(f.to, Number.MAX_SAFE_INTEGER),
	];
	if (f.project) {
		where.push(
			"(project LIKE ? ESCAPE '\\' OR project_dir LIKE ? ESCAPE '\\')",
		);
		const like = `%${f.project.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
		params.push(like, like);
	}
	if (f.sessionId) {
		where.push("session_id = ?");
		params.push(f.sessionId);
	}
	const rows = db
		.prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY ts`)
		.all(...params) as unknown as EventRow[];
	return rows.map(rowToEvent);
}

function rowToEvent(r: EventRow): UsageEvent {
	return {
		key: r.key,
		sessionId: r.session_id,
		timestamp: r.ts,
		model: r.model,
		project: r.project,
		projectDir: r.project_dir,
		gitBranch: r.git_branch,
		isSidechain: r.is_sidechain === 1,
		inputTokens: r.input,
		outputTokens: r.output,
		cacheWrite5mTokens: r.cw5m,
		cacheWrite1hTokens: r.cw1h,
		cacheReadTokens: r.cr,
		webSearchRequests: r.web,
		fast: r.fast === 1,
	};
}

export interface SessionMeta {
	title: string | null;
	/** Claude Code's own reported total (cost-state), if it wrote one. */
	reportedCost: number | null;
}

export function sessionMeta(db: Database): Map<string, SessionMeta> {
	const rows = db
		.prepare("SELECT session_id, title, cc_cost FROM sessions")
		.all() as {
		session_id: string;
		title: string | null;
		cc_cost: number | null;
	}[];
	return new Map(
		rows.map((r) => [
			r.session_id,
			{ title: r.title, reportedCost: r.cc_cost },
		]),
	);
}

export interface FileState {
	size: number;
	mtimeMs: number;
	offset: number;
}

export function fileState(db: Database, filePath: string): FileState | null {
	const row = db
		.prepare("SELECT size, mtime_ms, offset FROM files WHERE path = ?")
		.get(filePath) as
		| { size: number; mtime_ms: number; offset: number }
		| undefined;
	return row
		? { size: row.size, mtimeMs: row.mtime_ms, offset: row.offset }
		: null;
}
