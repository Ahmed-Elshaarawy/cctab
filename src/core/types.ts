/** One billable API response, deduplicated by `key`. Produced only by core/parser.ts. */
export interface UsageEvent {
	/** Dedup key: `message.id:requestId` (falls back to message.id, then record uuid). */
	key: string;
	sessionId: string;
	/** Epoch milliseconds (UTC). */
	timestamp: number;
	model: string;
	/** Real project path from the record's `cwd`; falls back to the encoded dir name. */
	project: string;
	/** Encoded project directory name under projects/ (stable grouping key). */
	projectDir: string;
	gitBranch: string | null;
	isSidechain: boolean;
	inputTokens: number;
	outputTokens: number;
	cacheWrite5mTokens: number;
	cacheWrite1hTokens: number;
	cacheReadTokens: number;
	webSearchRequests: number;
	fast: boolean;
}

/**
 * Claude Code's own cumulative cost for one model in one process of a session (a cost-state record).
 * model "" = an old record without a per-model breakdown (only the total is known).
 */
export interface ReportedUsage {
	sessionId: string;
	startTime: number;
	model: string;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	cacheWrite5mTokens: number;
	cacheWrite1hTokens: number;
	cacheReadTokens: number;
	webSearchRequests: number;
}

/** A prompt the user typed (see core/transcript.ts for what counts). Text is never stored here. */
export interface PromptRecord {
	uuid: string;
	sessionId: string;
	timestamp: number;
	cwd: string | null;
	gitBranch: string | null;
	isSidechain: boolean;
}

/** One use of a tool, skill, or subagent (names only: inputs are never stored). */
export interface ToolUse {
	/** tool_use block id, or the record uuid for a slash command. */
	id: string;
	sessionId: string;
	timestamp: number;
	/** tool: any tool call (incl. MCP) · skill: Skill call or /command · agent: subagent launch. */
	kind: "tool" | "skill" | "agent";
	name: string;
}

/** A session log file found on disk. */
export interface LogFile {
	path: string;
	/** Encoded project directory name (never decode it, see docs/log-format.md). */
	projectDir: string;
	sessionId: string;
	isSubagent: boolean;
}

export interface TokenTotals {
	inputTokens: number;
	outputTokens: number;
	cacheWrite5mTokens: number;
	cacheWrite1hTokens: number;
	cacheReadTokens: number;
}

export const totalTokens = (t: TokenTotals): number =>
	t.inputTokens +
	t.outputTokens +
	t.cacheWrite5mTokens +
	t.cacheWrite1hTokens +
	t.cacheReadTokens;
