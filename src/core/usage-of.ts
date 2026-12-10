// What you actually used in a time window: tools (incl. MCP), skills, and subagents.
// The indexer records them (tool_uses table, names only), so this is one query.
import type { Database } from "../utils/sqlite.js";

export interface UsageCounts {
	from: number;
	to: number;
	/** Sessions with any tool call, skill use, or slash command in the window. */
	sessions: number;
	/** Tool name → calls (built-in and MCP tools). */
	tools: Map<string, number>;
	/** Skill name → uses (Skill tool calls and /slash commands). */
	skills: Map<string, number>;
	/** Subagent type → launches. */
	agents: Map<string, number>;
}

/** Counts usage in [from, to) from the index. */
export function countUsage(
	db: Database,
	from: number,
	to = Number.MAX_SAFE_INTEGER,
): UsageCounts {
	const out: UsageCounts = {
		from,
		to,
		sessions: 0,
		tools: new Map(),
		skills: new Map(),
		agents: new Map(),
	};
	const rows = db
		.prepare(
			"SELECT kind, name, COUNT(*) AS n FROM tool_uses WHERE ts >= ? AND ts < ? GROUP BY kind, name",
		)
		.all(from, to) as { kind: string; name: string; n: number }[];
	const maps: Record<string, Map<string, number>> = {
		tool: out.tools,
		skill: out.skills,
		agent: out.agents,
	};
	for (const r of rows) maps[r.kind]?.set(r.name, r.n);
	const s = db
		.prepare(
			"SELECT COUNT(DISTINCT session_id) AS n FROM tool_uses WHERE ts >= ? AND ts < ?",
		)
		.get(from, to) as { n: number };
	out.sessions = s.n;
	return out;
}
