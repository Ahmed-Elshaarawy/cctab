// Session-level queries over the index: listing, lookup by id/prefix/title, details.
import type { Database } from "../utils/sqlite.js";

export interface SessionSummary {
	id: string;
	title: string | null;
	/** Working directory (from the records' cwd); falls back to the encoded project dir. */
	project: string;
	projectDir: string;
	branch: string | null;
	firstActive: number;
	lastActive: number;
	/** Prompts the user typed in the main conversation (not subagents). */
	prompts: number;
	responses: number;
	cost: number;
	backgroundCost: number;
	unknownCostEvents: number;
	subagents: number;
}

export interface SessionQuery {
	/** Sessions active in [from, to). */
	from?: number;
	to?: number;
	/** Case-insensitive substring of the project path. */
	project?: string;
	/** Only these ids. */
	ids?: string[];
	sort?: "recent" | "cost";
	limit?: number;
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// One row per session, combining responses (events), typed prompts, titles, and files.
const SESSIONS_SQL = `
WITH ids AS (
	SELECT session_id FROM events
	UNION SELECT session_id FROM prompts WHERE is_sidechain = 0
),
ev AS (
	SELECT session_id, MIN(ts) AS first, MAX(ts) AS last, COALESCE(SUM(cost), 0) AS cost,
		COALESCE(SUM(cost * background), 0) AS bg, SUM(cost IS NULL) AS unknown,
		SUM(1 - background) AS responses, MAX(project) AS project, MAX(project_dir) AS project_dir,
		MAX(git_branch) AS branch
	FROM events GROUP BY session_id
),
pr AS (
	-- The folder and branch of the first prompt: where the session started, which is where
	-- Claude Code files it (and where \`claude --resume\` must run), even if it cd'ed later.
	SELECT session_id, COUNT(*) AS prompts, MIN(ts) AS first, MAX(ts) AS last,
		(SELECT p.cwd FROM prompts p WHERE p.session_id = q.session_id AND p.is_sidechain = 0
			AND p.cwd IS NOT NULL ORDER BY p.ts LIMIT 1) AS cwd,
		(SELECT p.git_branch FROM prompts p WHERE p.session_id = q.session_id AND p.is_sidechain = 0
			AND p.git_branch IS NOT NULL ORDER BY p.ts DESC LIMIT 1) AS branch
	FROM prompts q WHERE is_sidechain = 0 GROUP BY session_id
),
fl AS (
	SELECT session_id, SUM(is_subagent) AS subagents, MAX(project_dir) AS project_dir
	FROM files GROUP BY session_id
)
SELECT ids.session_id AS id, s.title AS title,
	COALESCE(pr.cwd, NULLIF(ev.project, ''), ev.project_dir, fl.project_dir, '') AS project,
	COALESCE(ev.project_dir, fl.project_dir, '') AS project_dir,
	COALESCE(pr.branch, ev.branch) AS branch,
	MIN(COALESCE(ev.first, pr.first), COALESCE(pr.first, ev.first)) AS first,
	MAX(COALESCE(ev.last, pr.last), COALESCE(pr.last, ev.last)) AS last,
	COALESCE(pr.prompts, 0) AS prompts, COALESCE(ev.responses, 0) AS responses,
	COALESCE(ev.cost, 0) AS cost, COALESCE(ev.bg, 0) AS bg, COALESCE(ev.unknown, 0) AS unknown,
	COALESCE(fl.subagents, 0) AS subagents
FROM ids
LEFT JOIN ev USING (session_id)
LEFT JOIN pr USING (session_id)
LEFT JOIN fl USING (session_id)
LEFT JOIN sessions s USING (session_id)`;

interface Row {
	id: string;
	title: string | null;
	project: string;
	project_dir: string;
	branch: string | null;
	first: number;
	last: number;
	prompts: number;
	responses: number;
	cost: number;
	bg: number;
	unknown: number;
	subagents: number;
}

export function listSessions(
	db: Database,
	q: SessionQuery = {},
): SessionSummary[] {
	const where: string[] = [];
	const params: (string | number)[] = [];
	if (q.from !== undefined && q.from > 0) {
		where.push("last >= ?");
		params.push(q.from);
	}
	if (q.to !== undefined && q.to < Number.MAX_SAFE_INTEGER) {
		where.push("first < ?");
		params.push(q.to);
	}
	if (q.project) {
		where.push(
			"(project LIKE ? ESCAPE '\\' OR project_dir LIKE ? ESCAPE '\\')",
		);
		params.push(like(q.project), like(q.project));
	}
	if (q.ids) {
		if (q.ids.length === 0) return [];
		where.push(`id IN (${q.ids.map(() => "?").join(", ")})`);
		params.push(...q.ids);
	}
	const order = q.sort === "cost" ? "cost DESC, last DESC" : "last DESC";
	const limit = q.limit && q.limit > 0 ? ` LIMIT ${Math.floor(q.limit)}` : "";
	const rows = db
		.prepare(
			`SELECT * FROM (${SESSIONS_SQL})${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order}${limit}`,
		)
		.all(...params) as unknown as Row[];
	return rows.map((r) => ({
		id: r.id,
		title: r.title,
		project: r.project,
		projectDir: r.project_dir,
		branch: r.branch,
		firstActive: r.first,
		lastActive: r.last,
		prompts: r.prompts,
		responses: r.responses,
		cost: r.cost,
		backgroundCost: r.bg,
		unknownCostEvents: r.unknown,
		subagents: r.subagents,
	}));
}

export class SessionLookupError extends Error {
	constructor(
		message: string,
		readonly candidates: SessionSummary[] = [],
	) {
		super(message);
	}
}

/**
 * Finds one session from what a user typed: "last", a full id, a unique id prefix
 * (at least 4 characters), or a unique piece of its title.
 */
export function resolveSession(
	db: Database,
	ref: string,
	scope: Pick<SessionQuery, "project"> = {},
): SessionSummary {
	const r = ref.trim();
	if (!r)
		throw new SessionLookupError(
			'Give a session: an id, an id prefix, part of its title, or "last".',
		);
	if (r === "last" || r === "latest") {
		const [s] = listSessions(db, { ...scope, limit: 1 });
		if (!s) throw new SessionLookupError("No sessions found.");
		return s;
	}
	const pick = (ids: string[], what: string): SessionSummary | null => {
		if (ids.length === 0) return null;
		const found = listSessions(db, { ...scope, ids: ids.slice(0, 50) });
		if (found.length === 1 && found[0]) return found[0];
		if (found.length > 1)
			throw new SessionLookupError(
				`"${r}" matches ${found.length} sessions by ${what}. Be more specific:`,
				found.slice(0, 8),
			);
		return null;
	};
	if (/^[0-9a-f-]{4,}$/i.test(r)) {
		const ids = (
			db
				.prepare(
					`SELECT DISTINCT session_id AS id FROM (
						SELECT session_id FROM events UNION SELECT session_id FROM prompts
					) WHERE session_id LIKE ? ESCAPE '\\' LIMIT 51`,
				)
				.all(`${r.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`) as {
				id: string;
			}[]
		).map((x) => x.id);
		const byId = pick(ids, "id");
		if (byId) return byId;
	}
	const titled = (
		db
			.prepare(
				"SELECT session_id AS id FROM sessions WHERE title LIKE ? ESCAPE '\\' LIMIT 51",
			)
			.all(like(r)) as { id: string }[]
	).map((x) => x.id);
	const byTitle = pick(titled, "title");
	if (byTitle) return byTitle;
	throw new SessionLookupError(
		`No session matches "${r}". List them with: cctab sessions`,
	);
}

export interface ModelCost {
	model: string;
	responses: number;
	cost: number;
	unknownCostEvents: number;
}

/** Cost per model for one session, background calls included, most expensive first. */
export function sessionModels(db: Database, sessionId: string): ModelCost[] {
	return (
		db
			.prepare(
				`SELECT model, SUM(1 - background) AS responses, COALESCE(SUM(cost), 0) AS cost,
					SUM(cost IS NULL) AS unknown
				FROM events WHERE session_id = ? GROUP BY model ORDER BY cost DESC, responses DESC`,
			)
			.all(sessionId) as {
			model: string;
			responses: number;
			cost: number;
			unknown: number;
		}[]
	).map((r) => ({
		model: r.model,
		responses: r.responses,
		cost: r.cost,
		unknownCostEvents: r.unknown,
	}));
}

/** The session's transcript files known to the index: the main file first, then subagents. */
export function sessionFiles(
	db: Database,
	sessionId: string,
): { path: string; isSubagent: boolean }[] {
	return (
		db
			.prepare(
				"SELECT path, is_subagent FROM files WHERE session_id = ? ORDER BY is_subagent, path",
			)
			.all(sessionId) as { path: string; is_subagent: number }[]
	).map((r) => ({ path: r.path, isSubagent: r.is_subagent === 1 }));
}
