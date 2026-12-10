// Index storage and read queries. No zod and no parser imports: the statusline uses this module.
import fs from "node:fs";
import path from "node:path";
import { type Database, loadSqlite } from "../utils/sqlite.js";
import { cacheDir, indexFileName, resolveClaudeDir } from "./paths.js";
import { eventCost, pricingVersion } from "./pricing.js";
import { reconcileSessions } from "./reconcile.js";
import type { UsageEvent } from "./types.js";

/** Bump when the schema OR parsing rules change: the cache is then rebuilt from the logs. */
export const SCHEMA_VERSION = 6;

/** The index for a Claude Code folder (default: $CLAUDE_CONFIG_DIR or ~/.claude). */
export const defaultDbPath = (claudeDir: string = resolveClaudeDir()): string =>
	path.join(cacheDir(), indexFileName(claudeDir));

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
	fast INTEGER NOT NULL,
	-- USD at index time; NULL = unknown model. Re-priced when pricing.json changes.
	cost REAL,
	-- 1 = not a transcript response: Claude Code's reported cost minus what transcripts show
	-- (background calls such as titles and summaries). Rebuilt by core/reconcile.ts.
	background INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_session ON events (session_id);
-- Covering index: period totals are answered from the index alone (no table scan).
CREATE INDEX IF NOT EXISTS events_totals ON events (ts, input, output, cw5m, cw1h, cr, cost, background);
CREATE TABLE IF NOT EXISTS sessions (
	session_id TEXT PRIMARY KEY,
	title TEXT
);
-- Prompts the user typed: when and where, never the text (that's only in the opt-in search index).
CREATE TABLE IF NOT EXISTS prompts (
	uuid TEXT NOT NULL,
	file_id INTEGER NOT NULL,
	session_id TEXT NOT NULL,
	ts INTEGER NOT NULL,
	cwd TEXT,
	git_branch TEXT,
	is_sidechain INTEGER NOT NULL,
	-- Per session: a forked or resumed session may repeat another session's record uuids.
	PRIMARY KEY (session_id, uuid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS prompts_session ON prompts (session_id, is_sidechain, ts);
-- Tool calls, Skill uses, subagent launches, slash commands: names only, for doctor.
CREATE TABLE IF NOT EXISTS tool_uses (
	file_id INTEGER NOT NULL,
	id TEXT NOT NULL,
	kind TEXT NOT NULL,
	name TEXT NOT NULL,
	session_id TEXT NOT NULL,
	ts INTEGER NOT NULL,
	PRIMARY KEY (file_id, id, kind)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tool_uses_ts ON tool_uses (ts, kind, name, session_id);
-- Claude Code's own totals (cost-state records): one row per session, process start, and model.
CREATE TABLE IF NOT EXISTS reported (
	session_id TEXT NOT NULL,
	start_time INTEGER NOT NULL,
	model TEXT NOT NULL,
	cost REAL NOT NULL,
	input INTEGER NOT NULL,
	output INTEGER NOT NULL,
	cw5m INTEGER NOT NULL,
	cw1h INTEGER NOT NULL,
	cr INTEGER NOT NULL,
	web INTEGER NOT NULL,
	PRIMARY KEY (session_id, start_time, model)
) WITHOUT ROWID;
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
			"DROP TABLE IF EXISTS events; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS reported; DROP TABLE IF EXISTS prompts; DROP TABLE IF EXISTS tool_uses;",
		);
	}
	db.exec(SCHEMA);
	db.prepare(
		"INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)",
	).run(String(SCHEMA_VERSION));
	repriceIfNeeded(db);
	return db;
}

/** Recomputes stored costs when pricing.json changed since they were written. */
function repriceIfNeeded(db: Database): void {
	const current = pricingVersion();
	const row = db
		.prepare("SELECT value FROM meta WHERE key = 'pricing_version'")
		.get() as { value: string } | undefined;
	if (row?.value === current) return;
	const update = db.prepare("UPDATE events SET cost = ? WHERE key = ?");
	db.exec("BEGIN IMMEDIATE");
	try {
		for (const e of queryEvents(db, { from: 0, to: Number.MAX_SAFE_INTEGER }))
			update.run(eventCost(e), e.key);
		reconcileSessions(db); // background amounts depend on transcript costs
		db.prepare(
			"INSERT OR REPLACE INTO meta (key, value) VALUES ('pricing_version', ?)",
		).run(current);
		db.exec("COMMIT");
	} catch (err) {
		db.exec("ROLLBACK");
		throw err;
	}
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
	/** Match `project` exactly against the project path instead (cctab ui's project picker). */
	projectExact?: boolean;
	sessionId?: string;
	/** Include background-call cost from Claude Code's own totals (default true). */
	background?: boolean;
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

/** Transcript responses only (never the background rows). */
export function queryEvents(db: Database, f: EventFilter): UsageEvent[] {
	const { sql, params } = whereClause({ ...f, background: false });
	const rows = db
		.prepare(`SELECT * FROM events WHERE ${sql} ORDER BY ts`)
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
	/** Claude Code's own reported total (sum over its processes), if it wrote one. */
	reportedCost: number | null;
}

export function sessionMeta(db: Database): Map<string, SessionMeta> {
	const out = new Map<string, SessionMeta>();
	const titles = db.prepare("SELECT session_id, title FROM sessions").all() as {
		session_id: string;
		title: string | null;
	}[];
	for (const r of titles)
		out.set(r.session_id, { title: r.title, reportedCost: null });
	const costs = db
		.prepare(
			"SELECT session_id, SUM(cost) AS cost FROM reported GROUP BY session_id",
		)
		.all() as { session_id: string; cost: number }[];
	for (const r of costs) {
		const m = out.get(r.session_id) ?? { title: null, reportedCost: null };
		m.reportedCost = r.cost;
		out.set(r.session_id, m);
	}
	return out;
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

/** What a report can be grouped by in SQL. `bucket` = 15-minute UTC buckets (merged into local days in JS). */
export type AggregateBy = "none" | "project" | "model" | "session" | "bucket";

const GROUP_EXPR: Record<AggregateBy, string> = {
	none: "''",
	project: "project",
	model: "model",
	session: "session_id",
	bucket: "(ts / 900000)",
};

export const BUCKET_MS = 900_000;

export interface AggregateRow {
	key: string;
	inputTokens: number;
	outputTokens: number;
	cacheWrite5mTokens: number;
	cacheWrite1hTokens: number;
	cacheReadTokens: number;
	/** Sum of known costs, background included. */
	cost: number;
	/** Part of cost that is background calls (Claude Code's totals minus transcripts). */
	backgroundCost: number;
	/** Responses whose model has no known price. */
	unknownCostEvents: number;
	events: number;
	lastActive: number;
	/** A project path seen in the group (useful for --by session). */
	project: string;
}

function whereClause(f: EventFilter): {
	sql: string;
	params: (string | number)[];
} {
	const where = ["ts >= ?", "ts < ?"];
	const params: (string | number)[] = [
		f.from,
		Math.min(f.to, Number.MAX_SAFE_INTEGER),
	];
	if (f.project && f.projectExact) {
		where.push("project = ?");
		params.push(f.project);
	} else if (f.project) {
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
	if (f.background === false) where.push("background = 0");
	return { sql: where.join(" AND "), params };
}

/** Sums tokens and stored costs in SQL. Fast even for hundreds of thousands of responses. */
export function aggregate(
	db: Database,
	f: EventFilter,
	by: AggregateBy = "none",
): AggregateRow[] {
	const { sql, params } = whereClause(f);
	const key = GROUP_EXPR[by];
	const rows = db
		.prepare(
			`SELECT CAST(${key} AS TEXT) AS key,
				SUM(input) AS i, SUM(output) AS o, SUM(cw5m) AS w5, SUM(cw1h) AS w1, SUM(cr) AS r,
				COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(cost * background), 0) AS bg,
				SUM(cost IS NULL) AS unknown, SUM(1 - background) AS n,
				MAX(ts) AS last${by === "session" ? ", MAX(project) AS project" : ""}
			FROM events WHERE ${sql}${by === "none" ? "" : ` GROUP BY ${key}`}`,
		)
		.all(...params) as {
		key: string;
		i: number;
		o: number;
		w5: number;
		w1: number;
		r: number;
		cost: number;
		bg: number;
		unknown: number;
		n: number | null;
		last: number;
		project: string;
	}[];
	return rows
		.filter((r) => (r.n ?? 0) > 0 || r.cost > 0)
		.map((r) => ({
			key: r.key,
			inputTokens: r.i,
			outputTokens: r.o,
			cacheWrite5mTokens: r.w5,
			cacheWrite1hTokens: r.w1,
			cacheReadTokens: r.r,
			cost: r.cost,
			backgroundCost: r.bg,
			unknownCostEvents: r.unknown,
			events: r.n ?? 0,
			lastActive: r.last,
			project: r.project ?? "",
		}));
}

export function getMeta(db: Database, key: string): string | null {
	const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
		| { value: string }
		| undefined;
	return row?.value ?? null;
}

export function setMeta(db: Database, key: string, value: string): void {
	db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(
		key,
		value,
	);
}

/** Set after every full scan of the projects folder; the statusline uses it to decide on a refresh. */
export const LAST_FULL_INDEX = "last_full_index";
