// Live state of one `claude -p --output-format stream-json --verbose` run, fed line by line.
// Like transcripts, the stream repeats an API response's usage once per content block: usage is
// kept per message id (last one wins), never summed per line. Unknown lines are ignored.
import { eventCost } from "./pricing.js";
import type { UsageEvent } from "./types.js";

export interface StreamState {
	sessionId: string | null;
	/** Our running estimate from usage, until the result line gives Claude Code's own total. */
	costUSD: number;
	/** API responses seen. */
	responses: number;
	/** Name of the latest tool call ("Edit", "Bash", …): what the run is doing now. */
	lastTool: string | null;
	done: boolean;
	/** The result line's subtype: success, error_max_budget_usd, error_max_turns, … */
	result: string | null;
	isError: boolean;
	/** The result line's text on an error ("Invalid API key", …). */
	resultText: string | null;
	turns: number | null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;

export class StreamReader {
	readonly state: StreamState = {
		sessionId: null,
		costUSD: 0,
		responses: 0,
		lastTool: null,
		done: false,
		result: null,
		isError: false,
		resultText: null,
		turns: null,
	};
	private costs = new Map<string, number>();

	/** Returns true when the state changed. */
	push(line: string): boolean {
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			return false;
		}
		if (!isRec(raw)) return false;
		const s = this.state;
		if (typeof raw.session_id === "string" && !s.sessionId)
			s.sessionId = raw.session_id;
		if (raw.type === "assistant" && isRec(raw.message))
			return this.assistant(raw.message);
		if (raw.type === "result") {
			s.done = true;
			s.result = typeof raw.subtype === "string" ? raw.subtype : "unknown";
			s.isError = raw.is_error === true || s.result !== "success";
			if (typeof raw.total_cost_usd === "number")
				s.costUSD = num(raw.total_cost_usd);
			if (typeof raw.num_turns === "number") s.turns = raw.num_turns;
			if (s.isError) {
				const errs = Array.isArray(raw.errors)
					? raw.errors.filter((e): e is string => typeof e === "string")
					: [];
				s.resultText =
					typeof raw.result === "string" && raw.result
						? raw.result
						: errs.join("; ") || null;
			}
			return true;
		}
		return false;
	}

	private assistant(m: Rec): boolean {
		const s = this.state;
		let changed = false;
		if (Array.isArray(m.content)) {
			for (const block of m.content) {
				if (
					isRec(block) &&
					block.type === "tool_use" &&
					typeof block.name === "string"
				) {
					s.lastTool = block.name;
					changed = true;
				}
			}
		}
		const u = m.usage;
		if (!isRec(u) || typeof m.model !== "string" || s.done) return changed;
		const cc = isRec(u.cache_creation) ? u.cache_creation : null;
		const w1h = cc ? num(cc.ephemeral_1h_input_tokens) : 0;
		const e: UsageEvent = {
			key: "",
			sessionId: s.sessionId ?? "",
			timestamp: 0,
			model: m.model,
			project: "",
			projectDir: "",
			gitBranch: null,
			isSidechain: false,
			inputTokens: num(u.input_tokens),
			outputTokens: num(u.output_tokens),
			cacheWrite5mTokens: cc
				? num(cc.ephemeral_5m_input_tokens)
				: num(u.cache_creation_input_tokens),
			cacheWrite1hTokens: w1h,
			cacheReadTokens: num(u.cache_read_input_tokens),
			webSearchRequests: isRec(u.server_tool_use)
				? num(u.server_tool_use.web_search_requests)
				: 0,
			fast: u.speed === "fast",
		};
		const id = typeof m.id === "string" ? m.id : `#${this.costs.size}`;
		if (!this.costs.has(id)) s.responses++;
		// Unknown model: no price, so it adds nothing (the result line still brings the real total).
		this.costs.set(id, eventCost(e) ?? 0);
		let total = 0;
		for (const c of this.costs.values()) total += c;
		s.costUSD = total;
		return true;
	}
}
