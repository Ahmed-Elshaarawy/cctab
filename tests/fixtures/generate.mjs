// Regenerates the synthetic fixture tree under tests/fixtures/claude.
// All ids, paths, and text are fake. Structure mirrors real Claude Code 2.1.x logs (see docs/log-format.md).
// Run: node tests/fixtures/generate.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "claude");
fs.rmSync(root, { recursive: true, force: true });

const SID_A = "11111111-1111-4111-8111-111111111111";
const SID_B = "22222222-2222-4222-8222-222222222222";
const PROJ_A = "-home-dev-alpha";
const PROJ_B = "C--Users-dev-beta";
const CWD_A = "/home/dev/alpha";
const CWD_B = "C:\\Users\\dev\\beta";

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function usage({
	input = 0,
	output = 0,
	read = 0,
	w5 = 0,
	w1 = 0,
	web = 0,
	speed = "standard",
	breakdown = true,
}) {
	const u = {
		input_tokens: input,
		cache_creation_input_tokens: w5 + w1,
		cache_read_input_tokens: read,
		output_tokens: output,
		output_tokens_details: { thinking_tokens: Math.floor(output / 10) },
		server_tool_use: { web_search_requests: web, web_fetch_requests: 0 },
		service_tier: "standard",
		inference_geo: "global",
		speed,
		fallback_credit: null,
	};
	if (breakdown) {
		u.cache_creation = {
			ephemeral_1h_input_tokens: w1,
			ephemeral_5m_input_tokens: w5,
		};
		u.iterations = [
			{
				input_tokens: input,
				output_tokens: output,
				cache_read_input_tokens: read,
				cache_creation_input_tokens: w5 + w1,
				type: "message",
			},
		];
	}
	return u;
}

/** One API response, written as one line per content block (as Claude Code does). */
function assistant({
	sid,
	cwd,
	ts,
	msgId,
	reqId,
	model,
	u,
	blocks = ["text"],
	texts = [],
	tool = { name: "Read", input: { file_path: "/fake" } },
	sidechain = false,
	agentId,
}) {
	return blocks.map((kind, i) => ({
		parentUuid: uuid(),
		isSidechain: sidechain,
		message: {
			model,
			id: msgId,
			type: "message",
			role: "assistant",
			content: [
				kind === "tool_use"
					? {
							type: "tool_use",
							id: `toolu_${msgId}`,
							name: tool.name,
							input: tool.input,
						}
					: kind === "thinking"
						? { type: "thinking", thinking: texts[i] ?? "" }
						: { type: "text", text: texts[i] ?? "[redacted]" },
			],
			stop_reason: kind === "tool_use" ? "tool_use" : "end_turn",
			stop_sequence: null,
			usage: u,
		},
		requestId: reqId,
		type: "assistant",
		uuid: uuid(),
		timestamp: ts,
		userType: "external",
		entrypoint: "cli",
		cwd,
		sessionId: sid,
		version: "2.1.332",
		gitBranch: "main",
		...(agentId ? { agentId } : {}),
	}));
}

const user = (sid, cwd, ts, content = "[redacted prompt]", extra = {}) => ({
	parentUuid: null,
	isSidechain: false,
	type: "user",
	message: { role: "user", content },
	uuid: uuid(),
	timestamp: ts,
	cwd,
	sessionId: sid,
	version: "2.1.332",
	gitBranch: "main",
	...extra,
});

/** What Claude Code injects at session start (shapes from real transcripts; names are synthetic). */
const attachment = (sid, cwd, ts, a) => ({
	parentUuid: null,
	isSidechain: false,
	type: "attachment",
	attachment: a,
	uuid: uuid(),
	timestamp: ts,
	cwd,
	sessionId: sid,
	version: "2.1.332",
});
const startup = (sid, cwd, ts) => [
	attachment(sid, cwd, ts, {
		type: "skill_listing",
		content: [
			"- alpha-plugin:review: Review a change for bugs. Use when asked to review code before merging it into the main branch.",
			"- alpha-plugin:deploy: Deploy the app to staging or production with the release checklist.",
			"- notes (notes-local): Keep running notes for the current task.",
			"- alpha-plugin:changelog",
		].join("\n"),
		skillCount: 4,
		isInitial: true,
		names: [
			"alpha-plugin:review",
			"alpha-plugin:deploy",
			"notes",
			"alpha-plugin:changelog",
		],
		digests: ["d1", "d2", "d3", "d4"],
	}),
	attachment(sid, cwd, ts, {
		type: "deferred_tools_delta",
		addedNames: [
			"CronCreate",
			"mcp__weather__forecast",
			"mcp__weather__alerts",
			"mcp__plugin_alpha-plugin_db__query",
			"mcp__claude_ai_Drive__search",
		],
		addedLines: [
			"CronCreate",
			"mcp__weather__forecast",
			"mcp__weather__alerts",
			"mcp__plugin_alpha-plugin_db__query",
			"mcp__claude_ai_Drive__search",
		],
		removedNames: [],
		surfacedNames: [],
		surfacedDefinitions: [],
	}),
	attachment(sid, cwd, ts, {
		type: "mcp_instructions_delta",
		addedNames: ["weather", "claude.ai Drive"],
		addedBlocks: [
			"## weather\nUse forecast for the next 7 days and alerts for warnings. Always give temperatures in both units.",
			"## claude.ai Drive\nSearch the user's files before asking them to upload.",
		],
		removedNames: [],
	}),
	attachment(sid, cwd, ts, {
		type: "agent_listing_delta",
		addedTypes: ["general-purpose", "alpha-plugin:reviewer"],
		addedLines: [
			"- general-purpose: General agent for multi-step tasks.",
			"- alpha-plugin:reviewer: Reviews pull requests against the team checklist and reports findings.",
		],
		builtInTypes: ["general-purpose"],
		builtInPluginTypes: [],
		removedTypes: [],
		isInitial: true,
	}),
	attachment(sid, cwd, ts, {
		type: "hook_success",
		hookName: "SessionStart:startup",
		toolUseID: "hook-1",
		hookEvent: "SessionStart",
		content: "",
		stdout: "",
		stderr: "",
		exitCode: 0,
		command:
			"node /home/dev/.claude/plugins/cache/alpha-market/alpha-plugin/1.0.0/hooks/start.js",
		durationMs: 40,
	}),
	attachment(sid, cwd, ts, {
		type: "hook_additional_context",
		content: [
			"Remember to follow the alpha workflow for every task in this repository.",
		],
		hookName: "SessionStart",
		toolUseID: "hook-1",
		hookEvent: "SessionStart",
		isStartup: true,
	}),
	attachment(sid, cwd, ts, {
		type: "instructions",
		files: [
			{
				path: "/home/dev/.claude/CLAUDE.md",
				type: "User",
				content: "# Global\nUse tabs.\n",
			},
			{
				path: "/home/dev/alpha/CLAUDE.md",
				type: "Project",
				content: "# Alpha\nRun the tests with npm test before every commit.\n",
			},
		],
	}),
];

function write(rel, records) {
	const p = path.join(root, "projects", rel);
	fs.mkdirSync(path.dirname(p), { recursive: true });
	fs.writeFileSync(
		p,
		`${records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n")}\n`,
	);
}

// ── Project A, session A: crosses UTC midnight; dedup, 1h/5m cache, synthetic error, junk lines ──
write(`${PROJ_A}/${SID_A}.jsonl`, [
	{ type: "mode", mode: "normal", sessionId: SID_A },
	{ type: "ai-title", aiTitle: "Fixture session alpha", sessionId: SID_A },
	...startup(SID_A, CWD_A, "2026-11-30T23:49:59.000Z"),
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:50:00.000Z",
		"Please fix the flaky login test in the auth module",
	),
	// A1: opus, 3 lines for one response → must count once
	...assistant({
		sid: SID_A,
		cwd: CWD_A,
		ts: "2026-11-30T23:50:05.000Z",
		msgId: "msg_A1",
		reqId: "req_A1",
		model: "claude-opus-5-5",
		blocks: ["thinking", "text", "tool_use"],
		texts: [
			"The login test probably races the session timeout.",
			"I'll start by reading the login test.",
		],
		tool: {
			name: "Read",
			input: { file_path: "/home/dev/alpha/tests/login.test.ts" },
		},
		u: usage({ input: 10, output: 1000, read: 20000, w1: 10000 }),
	}),
	// Tool output: a user record, but never something the user typed
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:50:07.000Z",
		[
			{
				type: "tool_result",
				tool_use_id: "toolu_fake",
				content: "test('login', …)",
			},
		],
		{ toolUseResult: { type: "text" }, sourceToolAssistantUUID: "x" },
	),
	// Injected by Claude Code: never shown as the user's words
	user(SID_A, CWD_A, "2026-11-30T23:51:00.000Z", "Hidden meta instruction", {
		isMeta: true,
	}),
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:51:01.000Z",
		"<system-reminder>Background note</system-reminder>",
	),
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:52:00.000Z",
		"<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>",
	),
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:52:30.000Z",
		"<bash-input>npm test</bash-input>",
	),
	user(
		SID_A,
		CWD_A,
		"2026-11-30T23:52:40.000Z",
		"<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>",
	),
	user(SID_A, CWD_A, "2026-11-30T23:53:00.000Z", [
		{ type: "text", text: "[Request interrupted by user]" },
	]),
	user(SID_A, CWD_A, "2026-12-01T00:05:00.000Z", [
		{ type: "text", text: "Here is a screenshot of the failing login test" },
		{
			type: "image",
			source: { type: "base64", media_type: "image/png", data: "AAAA" },
		},
	]),
	{
		type: "attachment",
		attachment: { type: "fake" },
		uuid: uuid(),
		timestamp: "2026-11-30T23:50:06.000Z",
		sessionId: SID_A,
		cwd: CWD_A,
	},
	// A2: opus, old-style usage without cache_creation breakdown → write priced as 5m
	...assistant({
		sid: SID_A,
		cwd: CWD_A,
		ts: "2026-12-01T00:10:00.000Z",
		msgId: "msg_A2",
		reqId: "req_A2",
		model: "claude-opus-5-5",
		texts: [
			"Fixed: the login test timeout was too short for the session refresh.",
		],
		u: usage({
			input: 5,
			output: 500,
			read: 30000,
			w5: 2000,
			breakdown: false,
		}),
	}),
	// synthetic API error: zero usage, no requestId
	{
		...assistant({
			sid: SID_A,
			cwd: CWD_A,
			ts: "2026-12-01T00:11:00.000Z",
			msgId: "msg_SYN",
			reqId: undefined,
			model: "<synthetic>",
			u: usage({}),
		})[0],
		isApiErrorMessage: true,
	},
	{ type: "some-future-record-type", whatever: true, sessionId: SID_A },
	// Compaction: a summary Claude Code wrote, shown as a marker only
	user(
		SID_A,
		CWD_A,
		"2026-12-01T00:20:00.000Z",
		"This session is being continued from a previous conversation…",
		{
			isCompactSummary: true,
			isVisibleInTranscriptOnly: true,
		},
	),
	'{"type":"assistant","message": {broken json',
	"",
	{
		type: "cost-state",
		sessionId: SID_A,
		// Opus matches the transcripts exactly; Haiku includes $0.01 of background calls
		// (100K input tokens) that never reach a transcript.
		totalCostUSD: 0.23551,
		totalDuration: 1000,
		totalAPIDuration: 500,
		totalLinesAdded: 0,
		totalLinesRemoved: 0,
		startTime: 1795000000000,
		modelUsage: {
			"claude-opus-5-5": {
				inputTokens: 15,
				outputTokens: 1500,
				thinkingTokens: 150,
				cacheReadInputTokens: 50000,
				cacheCreationInputTokens: 12000,
				cacheCreationEphemeral5mInputTokens: 2000,
				cacheCreationEphemeral1hInputTokens: 10000,
				webSearchRequests: 0,
				costUSD: 0.13006,
			},
			"claude-haiku-5-5": {
				inputTokens: 251000,
				outputTokens: 300,
				thinkingTokens: 30,
				cacheReadInputTokens: 0,
				cacheCreationInputTokens: 0,
				cacheCreationEphemeral5mInputTokens: 0,
				cacheCreationEphemeral1hInputTokens: 0,
				webSearchRequests: 2,
				costUSD: 0.10545,
			},
		},
		hasUnknownModelCost: false,
	},
]);

// Subagent of session A: haiku, web search, and one request above the 100K tier threshold
write(`${PROJ_A}/${SID_A}/subagents/agent-aaaa1111.jsonl`, [
	user(
		SID_A,
		CWD_A,
		"2026-12-01T00:11:30.000Z",
		"Search the docs for the session timeout setting",
		{ isSidechain: true, agentId: "aaaa1111" },
	),
	...assistant({
		sid: SID_A,
		cwd: CWD_A,
		ts: "2026-12-01T00:12:00.000Z",
		msgId: "msg_S1",
		reqId: "req_S1",
		model: "claude-haiku-5-5",
		sidechain: true,
		agentId: "aaaa1111",
		blocks: ["text", "tool_use"],
		texts: ["Found the session timeout setting in config/auth.ts."],
		tool: { name: "WebSearch", input: { query: "session timeout docs" } },
		u: usage({ input: 1000, output: 200, web: 2 }),
	}),
	...assistant({
		sid: SID_A,
		cwd: CWD_A,
		ts: "2026-12-01T00:13:00.000Z",
		msgId: "msg_S2",
		reqId: "req_S2",
		model: "claude-haiku-5-5",
		sidechain: true,
		agentId: "aaaa1111",
		u: usage({ input: 150000, output: 100 }),
	}),
]);
fs.writeFileSync(
	path.join(
		root,
		"projects",
		PROJ_A,
		SID_A,
		"subagents",
		"agent-aaaa1111.meta.json",
	),
	'{"agentType":"general-purpose"}\n',
);

// ── Project B, session B: sonnet, unknown model, fast mode ──
write(`${PROJ_B}/${SID_B}.jsonl`, [
	user(
		SID_B,
		CWD_B,
		"2026-12-05T10:00:00.000Z",
		"Explain the café pricing table",
	),
	...assistant({
		sid: SID_B,
		cwd: CWD_B,
		ts: "2026-12-05T10:00:10.000Z",
		msgId: "msg_B1",
		reqId: "req_B1",
		model: "claude-sonnet-5-5",
		texts: ["Here is how the café pricing table works."],
		u: usage({ input: 100, output: 2000, read: 50000, w1: 5000 }),
	}),
	...assistant({
		sid: SID_B,
		cwd: CWD_B,
		ts: "2026-12-05T10:05:00.000Z",
		msgId: "msg_B2",
		reqId: "req_B2",
		model: "claude-future-9",
		blocks: ["tool_use"],
		tool: { name: "Skill", input: { skill: "alpha-plugin:review" } },
		u: usage({ input: 100, output: 100 }),
	}),
	...assistant({
		sid: SID_B,
		cwd: CWD_B,
		ts: "2026-12-05T10:06:00.000Z",
		msgId: "msg_B3",
		reqId: "req_B3",
		model: "claude-opus-5-5",
		blocks: ["tool_use"],
		tool: { name: "mcp__weather__forecast", input: { city: "Cairo" } },
		u: usage({ input: 10, output: 1000, speed: "fast" }),
	}),
]);

// Non-session files that discovery must ignore
fs.mkdirSync(path.join(root, "projects", PROJ_B, "memory"), {
	recursive: true,
});
fs.writeFileSync(
	path.join(root, "projects", PROJ_B, "memory", "MEMORY.md"),
	"# fake\n",
);

// Statusline stdin sample (shape from the official docs)
fs.writeFileSync(
	path.join(here, "statusline-input.json"),
	`${JSON.stringify(
		{
			session_id: SID_A,
			transcript_path: `${CWD_A}/.claude/projects/${PROJ_A}/${SID_A}.jsonl`,
			cwd: CWD_A,
			model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
			workspace: { current_dir: CWD_A, project_dir: CWD_A, added_dirs: [] },
			version: "2.1.332",
			output_style: { name: "default" },
			cost: {
				total_cost_usd: 1.2345,
				total_duration_ms: 600000,
				total_api_duration_ms: 120000,
				total_lines_added: 42,
				total_lines_removed: 7,
			},
			context_window: {
				total_input_tokens: 84000,
				total_output_tokens: 1200,
				context_window_size: 1000000,
				used_percentage: 8.4,
				remaining_percentage: 91.6,
				current_usage: {
					input_tokens: 10,
					output_tokens: 1200,
					cache_creation_input_tokens: 4000,
					cache_read_input_tokens: 80000,
				},
			},
			exceeds_200k_tokens: false,
			fast_mode: false,
			effort: { level: "medium" },
			thinking: { enabled: true },
			rate_limits: {
				five_hour: { used_percentage: 23.5, resets_at: 1796000000 },
				seven_day: { used_percentage: 41.2, resets_at: 1796500000 },
			},
		},
		null,
		2,
	)}\n`,
);
console.log("fixtures written to", root);
