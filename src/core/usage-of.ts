// What you actually used in a time window: tools (incl. MCP), skills, and subagents, counted
// from the tool calls in transcripts (main and subagent files) and from slash commands.
// Only names and counts; nothing else is kept.
import fs from "node:fs";
import { readLines } from "./lines.js";
import { userEntries } from "./transcript.js";
import type { LogFile } from "./types.js";

export interface UsageCounts {
	from: number;
	to: number;
	/** Sessions with any activity in the window. */
	sessions: number;
	/** Tool name → calls (built-in and MCP tools). */
	tools: Map<string, number>;
	/** Skill name → uses (Skill tool calls and /slash commands). */
	skills: Map<string, number>;
	/** Subagent type → launches. */
	agents: Map<string, number>;
}

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const bump = (m: Map<string, number>, k: string) =>
	m.set(k, (m.get(k) ?? 0) + 1);

/** Counts usage in [from, to). Files last modified before `from` are skipped unread. */
export async function countUsage(
	files: LogFile[],
	from: number,
	to = Number.MAX_SAFE_INTEGER,
): Promise<UsageCounts> {
	const out: UsageCounts = {
		from,
		to,
		sessions: 0,
		tools: new Map(),
		skills: new Map(),
		agents: new Map(),
	};
	const sessions = new Set<string>();
	for (const f of files) {
		let st: fs.Stats;
		try {
			st = fs.statSync(f.path);
		} catch {
			continue;
		}
		if (st.mtimeMs < from) continue;
		const seen = new Set<string>(); // a response is written once per content block
		for await (const { line } of readLines(f.path)) {
			const toolUse = line.includes('"tool_use"');
			const command = !toolUse && line.includes("<command-name>");
			if (!toolUse && !command) continue;
			let r: unknown;
			try {
				r = JSON.parse(line);
			} catch {
				continue;
			}
			if (!isObj(r)) continue;
			const ts = Date.parse(typeof r.timestamp === "string" ? r.timestamp : "");
			if (Number.isNaN(ts) || ts < from || ts >= to) continue;
			if (command && r.type === "user") {
				const [e] = userEntries(r);
				if (e?.kind === "command" && e.name.startsWith("/")) {
					bump(out.skills, e.name.slice(1));
					sessions.add(f.sessionId);
				}
				continue;
			}
			if (
				r.type !== "assistant" ||
				!isObj(r.message) ||
				!Array.isArray(r.message.content)
			)
				continue;
			for (const b of r.message.content) {
				if (!isObj(b) || b.type !== "tool_use" || typeof b.name !== "string")
					continue;
				const id = typeof b.id === "string" ? b.id : null;
				if (id) {
					if (seen.has(id)) continue;
					seen.add(id);
				}
				sessions.add(f.sessionId);
				bump(out.tools, b.name);
				const input = isObj(b.input) ? b.input : {};
				if (b.name === "Skill" && typeof input.skill === "string")
					bump(out.skills, input.skill.replace(/^\//, ""));
				if (b.name === "Agent" || b.name === "Task")
					// Without a type, Claude Code starts its general-purpose agent.
					bump(
						out.agents,
						typeof input.subagent_type === "string" && input.subagent_type
							? input.subagent_type
							: "general-purpose",
					);
			}
		}
	}
	out.sessions = sessions.size;
	return out;
}
