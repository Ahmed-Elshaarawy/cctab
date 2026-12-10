import { readLines } from "./lines.js";
import {
	AiTitleSchema,
	AssistantRecordSchema,
	CostStateSchema,
} from "./schema.js";
import { userEntries } from "./transcript.js";
import type {
	LogFile,
	PromptRecord,
	ReportedUsage,
	UsageEvent,
} from "./types.js";

export type ParsedLine =
	| { kind: "usage"; event: UsageEvent }
	| { kind: "title"; sessionId: string; title: string }
	| { kind: "cost-state"; reported: ReportedUsage[] }
	/** Something the user typed (not tool output or injected text): counted per session. */
	| { kind: "prompt"; prompt: PromptRecord }
	/** A valid record we don't need (most lines). Not an error. */
	| { kind: "ignored" }
	/** Malformed JSON, or a usage-bearing record whose shape we couldn't read. Counted for --verbose. */
	| { kind: "invalid"; reason: string };

const IGNORED: ParsedLine = { kind: "ignored" };
const SYNTHETIC_MODEL = "<synthetic>";

/**
 * Parses one JSONL line. Never throws.
 * Cheap substring checks skip ~80% of lines without JSON.parse.
 */
export function parseLine(line: string, file: LogFile): ParsedLine {
	if (!line) return IGNORED;
	const maybeUsage = line.includes('"usage"');
	const maybeCost = !maybeUsage && line.includes('"cost-state"');
	const maybeTitle = !maybeUsage && !maybeCost && line.includes('"ai-title"');
	// Tool results are user records too, and most of a transcript's bytes: skip them unparsed.
	const maybePrompt =
		line.includes('"type":"user"') && !line.includes('"toolUseResult"');
	if (!maybeUsage && !maybeCost && !maybeTitle && !maybePrompt) {
		// Still detect garbage so --verbose can report it.
		return looksLikeJsonObject(line)
			? IGNORED
			: { kind: "invalid", reason: "not a JSON object" };
	}

	let raw: unknown;
	try {
		raw = JSON.parse(line);
	} catch {
		return { kind: "invalid", reason: "malformed JSON" };
	}
	if (typeof raw !== "object" || raw === null)
		return { kind: "invalid", reason: "not a JSON object" };
	const type = (raw as { type?: unknown }).type;

	if (type === "user") {
		const [entry] = userEntries(raw as Record<string, unknown>);
		if (entry?.kind !== "prompt") return IGNORED;
		const r = raw as Record<string, unknown>;
		const s = (v: unknown) => (typeof v === "string" && v ? v : null);
		return {
			kind: "prompt",
			prompt: {
				uuid: entry.uuid,
				sessionId: s(r.sessionId) ?? s(r.session_id) ?? file.sessionId,
				timestamp: entry.ts,
				cwd: s(r.cwd),
				gitBranch: s(r.gitBranch),
				isSidechain: entry.sidechain || file.isSubagent,
			},
		};
	}

	if (type === "assistant") {
		const r = AssistantRecordSchema.safeParse(raw);
		if (!r.success)
			return { kind: "invalid", reason: "unreadable assistant record" };
		const rec = r.data;
		if (rec.message.model === SYNTHETIC_MODEL) return IGNORED;
		const ts = Date.parse(rec.timestamp);
		if (Number.isNaN(ts)) return { kind: "invalid", reason: "bad timestamp" };
		const u = rec.message.usage;
		// Older logs lack the 5m/1h breakdown: treat all cache writes as 5m (the historical default).
		const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
		const w5m = u.cache_creation
			? (u.cache_creation.ephemeral_5m_input_tokens ?? 0)
			: u.cache_creation_input_tokens;
		const msgId = rec.message.id;
		const key = msgId
			? rec.requestId
				? `${msgId}:${rec.requestId}`
				: msgId
			: (rec.uuid ?? `${file.path}:${ts}`);
		return {
			kind: "usage",
			event: {
				key,
				sessionId: rec.sessionId ?? rec.session_id ?? file.sessionId,
				timestamp: ts,
				model: rec.message.model,
				project: rec.cwd || file.projectDir,
				projectDir: file.projectDir,
				gitBranch: rec.gitBranch || null,
				isSidechain: rec.isSidechain ?? file.isSubagent,
				inputTokens: u.input_tokens,
				outputTokens: u.output_tokens,
				cacheWrite5mTokens: w5m,
				cacheWrite1hTokens: w1h,
				cacheReadTokens: u.cache_read_input_tokens,
				webSearchRequests: u.server_tool_use?.web_search_requests ?? 0,
				fast: u.speed === "fast",
			},
		};
	}
	if (type === "cost-state") {
		const r = CostStateSchema.safeParse(raw);
		if (!r.success) return IGNORED;
		const { sessionId, startTime, modelUsage, totalCostUSD } = r.data;
		const models = Object.entries(modelUsage);
		const reported: ReportedUsage[] = models.map(([model, u]) => {
			// Old records may lack the 5m/1h split: count unsplit writes as 5m, like transcripts.
			const w1h = u.cacheCreationEphemeral1hInputTokens;
			return {
				sessionId,
				startTime,
				model,
				cost: u.costUSD,
				inputTokens: u.inputTokens,
				outputTokens: u.outputTokens,
				cacheWrite5mTokens: Math.max(0, u.cacheCreationInputTokens - w1h),
				cacheWrite1hTokens: w1h,
				cacheReadTokens: u.cacheReadInputTokens,
				webSearchRequests: u.webSearchRequests,
			};
		});
		// A process that hasn't spent anything yet writes $0 and no models: nothing to record.
		if (reported.length === 0 && totalCostUSD > 0) {
			reported.push({
				sessionId,
				startTime,
				model: "",
				cost: totalCostUSD,
				inputTokens: 0,
				outputTokens: 0,
				cacheWrite5mTokens: 0,
				cacheWrite1hTokens: 0,
				cacheReadTokens: 0,
				webSearchRequests: 0,
			});
		}
		return { kind: "cost-state", reported };
	}
	if (type === "ai-title") {
		const r = AiTitleSchema.safeParse(raw);
		return r.success
			? { kind: "title", sessionId: r.data.sessionId, title: r.data.aiTitle }
			: IGNORED;
	}
	return IGNORED;
}

function looksLikeJsonObject(line: string): boolean {
	const s = line.trimEnd();
	return s.startsWith("{") && s.endsWith("}");
}

export { type LineChunk, readLines } from "./lines.js";

export interface ParseStats {
	lines: number;
	invalid: number;
	invalidReasons: Record<string, number>;
}

export const emptyStats = (): ParseStats => ({
	lines: 0,
	invalid: 0,
	invalidReasons: {},
});

export function countLine(stats: ParseStats, parsed: ParsedLine): void {
	stats.lines++;
	if (parsed.kind === "invalid") {
		stats.invalid++;
		stats.invalidReasons[parsed.reason] =
			(stats.invalidReasons[parsed.reason] ?? 0) + 1;
	}
}

/** Parses whole files into deduplicated events, without the index. Used by tests and as a fallback. */
export async function parseFiles(
	files: LogFile[],
): Promise<{ events: UsageEvent[]; stats: ParseStats }> {
	const seen = new Set<string>();
	const events: UsageEvent[] = [];
	const stats = emptyStats();
	for (const f of files) {
		for await (const { line } of readLines(f.path)) {
			const p = parseLine(line, f);
			countLine(stats, p);
			if (p.kind === "usage" && !seen.has(p.event.key)) {
				seen.add(p.event.key);
				events.push(p.event);
			}
		}
	}
	return { events, stats };
}
