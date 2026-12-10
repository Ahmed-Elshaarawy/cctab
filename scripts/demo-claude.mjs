// Builds a synthetic Claude Code folder for the README GIFs (docs/sessions.tape, docs/doctor.tape).
// Everything is invented: plugins, servers, prompts, paths. Dates are relative to now, so
// `--days 30` always covers them. Output: .demo/claude (git-ignored).
// Run: node scripts/demo-claude.mjs
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(".demo", "claude");
fs.rmSync(root, { recursive: true, force: true });
const put = (rel, data) => {
	const p = path.join(root, rel);
	fs.mkdirSync(path.dirname(p), { recursive: true });
	fs.writeFileSync(
		p,
		typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`,
	);
};

// ── Config: three plugins from a fake marketplace, one with a SessionStart hook ──
const PLUGINS = [
	"code-review",
	"design-kit",
	"release-notes",
	"session-memory",
];
// Claude Code logs plugin hook commands unexpanded.
// biome-ignore lint/suspicious/noTemplateCurlyInString: literal placeholder
const HOOK = "${CLAUDE_PLUGIN_ROOT}/hooks/start.sh";
put("settings.json", {
	model: "sonnet",
	enabledPlugins: Object.fromEntries(PLUGINS.map((p) => [`${p}@acme`, true])),
});
const installPath = (p) =>
	path.join(root, "plugins", "cache", "acme", p, "1.0.0");
put("plugins/installed_plugins.json", {
	version: 2,
	plugins: Object.fromEntries(
		PLUGINS.map((p) => [
			`${p}@acme`,
			[{ scope: "user", installPath: installPath(p), version: "1.0.0" }],
		]),
	),
});
put(
	path.relative(
		root,
		path.join(installPath("session-memory"), "hooks", "hooks.json"),
	),
	{
		hooks: { SessionStart: [{ hooks: [{ type: "command", command: HOOK }] }] },
	},
);
put(".claude.json", {
	mcpServers: {
		github: { command: "gh-mcp" },
		browser: { command: "browser-mcp" },
	},
});

// Your own skills (folders on disk make them "yours").
const desc = (s, n) =>
	`${s} ${"Covers the usual cases and the edge cases the team keeps running into. ".repeat(n)}`.trim();
const OWN = {
	"changelog-writer": desc(
		"Write changelog entries from merged pull requests.",
		4,
	),
	"api-docs": desc("Document HTTP endpoints from the route handlers.", 4),
	"sql-helper": desc("Explain and tune slow SQL queries.", 11),
	"standup-notes": desc("Turn yesterday's commits into standup notes.", 10),
	"regex-explainer": desc("Explain a regular expression piece by piece.", 9),
};
for (const [name, d] of Object.entries(OWN))
	put(
		`skills/${name}/SKILL.md`,
		`---\nname: ${name}\ndescription: ${d}\n---\n`,
	);

// ── Startup context (what Claude Code injects before the first prompt) ──
const SKILLS = {
	"code-review:review": desc("Review a change for bugs before merging.", 5),
	"code-review:security": desc("Check a change for security problems.", 5),
	"code-review:tests": desc("Find missing tests for a change.", 3),
	...Object.fromEntries(
		[
			"tokens",
			"palette",
			"typography",
			"spacing",
			"icons",
			"motion",
			"audit",
		].map((s) => [
			`design-kit:${s}`,
			desc(`Design-system ${s} guidance for UI work.`, 6),
		]),
	),
	"release-notes:draft": desc("Draft release notes from the git log.", 4),
	...OWN,
};
const MCP_TOOLS = [
	...["get_pull_request", "list_issues", "create_comment", "search_code"].map(
		(t) => `mcp__github__${t}`,
	),
	...[
		"navigate",
		"click",
		"type",
		"screenshot",
		"read_console",
		"evaluate",
		"wait_for",
	].map((t) => `mcp__browser__${t}`),
	...["list_events", "create_event"].map(
		(t) => `mcp__claude_ai_Calendar__${t}`,
	),
];

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const base = (sid, cwd, ts) => ({
	uuid: uuid(),
	timestamp: ts,
	cwd,
	sessionId: sid,
	version: "2.1.332",
	gitBranch: "main",
	isSidechain: false,
});
const att = (sid, cwd, ts, a) => ({
	...base(sid, cwd, ts),
	parentUuid: null,
	type: "attachment",
	attachment: a,
});
const startup = (sid, cwd, ts) => [
	att(sid, cwd, ts, {
		type: "skill_listing",
		content: Object.entries(SKILLS)
			.map(([k, d]) => `- ${k}: ${d}`)
			.join("\n"),
		names: Object.keys(SKILLS),
		skillCount: Object.keys(SKILLS).length,
		isInitial: true,
	}),
	att(sid, cwd, ts, {
		type: "deferred_tools_delta",
		addedNames: ["CronCreate", "WebFetch", ...MCP_TOOLS],
		addedLines: ["CronCreate", "WebFetch", ...MCP_TOOLS],
		removedNames: [],
		surfacedDefinitions: [],
	}),
	att(sid, cwd, ts, {
		type: "mcp_instructions_delta",
		addedNames: ["github", "browser", "claude.ai Calendar"],
		addedBlocks: [
			`## github\n${desc("Use these tools for pull requests and issues.", 10)}`,
			`## browser\n${desc("Drive a real browser: navigate first, then read the page before clicking.", 40)}`,
			`## claude.ai Calendar\n${desc("Check the calendar before proposing meeting times.", 14)}`,
		],
		removedNames: [],
	}),
	att(sid, cwd, ts, {
		type: "agent_listing_delta",
		addedTypes: [
			"general-purpose",
			"code-review:reviewer",
			"design-kit:critic",
		],
		addedLines: [
			"- general-purpose: General agent for multi-step tasks.",
			`- code-review:reviewer: ${desc("Reviews pull requests against the checklist.", 3)}`,
			`- design-kit:critic: ${desc("Critiques a UI screen against the design system.", 5)}`,
		],
		builtInTypes: ["general-purpose"],
		isInitial: true,
	}),
	att(sid, cwd, ts, {
		type: "hook_success",
		hookName: "SessionStart:startup",
		toolUseID: "hook-1",
		hookEvent: "SessionStart",
		command: HOOK,
		exitCode: 0,
	}),
	att(sid, cwd, ts, {
		type: "hook_additional_context",
		content: [
			`Notes from earlier sessions: ${desc("The team prefers small pull requests.", 12)}`,
		],
		hookName: "SessionStart",
		toolUseID: "hook-1",
		hookEvent: "SessionStart",
	}),
	att(sid, cwd, ts, {
		type: "instructions",
		files: [
			{
				path: "/home/dev/.claude/CLAUDE.md",
				type: "User",
				content: `# Global\n${desc("Prefer small functions.", 20)}`,
			},
			{
				path: `${cwd}/CLAUDE.md`,
				type: "Project",
				content: `# Shop\n${desc("Run pnpm test before every commit.", 30)}`,
			},
		],
	}),
];

const assistant = (sid, cwd, ts, id, model, text, tool, u) => ({
	...base(sid, cwd, ts),
	type: "assistant",
	requestId: `req_${id}`,
	message: {
		id: `msg_${id}`,
		type: "message",
		role: "assistant",
		model,
		content: [
			{ type: "text", text },
			...(tool
				? [
						{
							type: "tool_use",
							id: `toolu_${id}`,
							name: tool.name,
							input: tool.input ?? {},
						},
					]
				: []),
		],
		usage: {
			input_tokens: u.input,
			output_tokens: u.output,
			cache_read_input_tokens: u.read,
			cache_creation_input_tokens: u.write,
			cache_creation: {
				ephemeral_5m_input_tokens: u.write,
				ephemeral_1h_input_tokens: 0,
			},
		},
	},
});
const user = (sid, cwd, ts, text) => ({
	...base(sid, cwd, ts),
	parentUuid: null,
	type: "user",
	message: { role: "user", content: text },
});

// ── Sessions over the last two weeks ──
const T = {
	review: { name: "Skill", input: { skill: "code-review:review" } },
	pr: { name: "mcp__github__get_pull_request", input: {} },
	reviewer: { name: "Agent", input: { subagent_type: "code-review:reviewer" } },
	read: { name: "Read", input: { file_path: "/home/dev/shop/src/cart.ts" } },
	edit: { name: "Edit", input: {} },
	changelog: { name: "Skill", input: { skill: "changelog-writer" } },
	apiDocs: { name: "Skill", input: { skill: "api-docs" } },
	notes: { name: "Skill", input: { skill: "release-notes:draft" } },
	issues: { name: "mcp__github__list_issues", input: {} },
};
const SESSIONS = [
	[
		13,
		"shop-api",
		"Fix rounding in cart totals",
		"Cart totals are off by a cent when a coupon applies. Can you fix the rounding?",
		"Rounding happened per line item; I moved it to the order total.",
		[T.read, T.edit],
	],
	[
		12,
		"shop-web",
		"Review the checkout refactor PR",
		"Review the checkout refactor PR before we merge it",
		"The checkout PR looks good apart from one missing null check.",
		[T.pr, T.review, T.reviewer],
	],
	[
		10,
		"shop-api",
		"Add pagination to the orders API",
		"Add cursor pagination to GET /orders",
		"Orders now page with a cursor; the old offset parameter still works.",
		[T.read, T.edit, T.apiDocs],
	],
	[
		9,
		"shop-api",
		"Speed up the product search query",
		"Product search takes 2 seconds on large catalogs",
		"An index on (category, name) brings search down to 40 ms.",
		[T.read, T.edit],
	],
	[
		7,
		"shop-web",
		"Fix the flaky login test",
		"The login test fails about one run in ten",
		"The test raced the session timeout; it now waits for the redirect.",
		[T.read, T.edit],
	],
	[
		6,
		"shop-web",
		"Review the coupon banner PR",
		"Review PR 412, the coupon banner",
		"Two small issues in the coupon banner PR, both inline.",
		[T.pr, T.review, T.reviewer],
	],
	[
		4,
		"shop-api",
		"Add retries to the webhook sender",
		"Webhooks to slow partners time out. Add retries with backoff.",
		"Webhooks now retry three times with exponential backoff.",
		[T.read, T.edit, T.issues],
	],
	[
		3,
		"shop-api",
		"Write release notes for 2.4",
		"Write the release notes for 2.4",
		"Release notes for 2.4 are in CHANGELOG.md.",
		[T.changelog, T.notes],
	],
	[
		1,
		"shop-web",
		"Review the search page PR",
		"Review the new search page PR",
		"The search page PR is ready; I left one suggestion on debouncing.",
		[T.pr, T.review, T.reviewer, T.review],
	],
	[
		0,
		"shop-api",
		"Document the payments endpoints",
		"Document the payments endpoints for the partner team",
		"The payments endpoints are documented in docs/payments.md.",
		[T.apiDocs, T.read],
	],
];
const DAY = 86_400_000;
const now = Date.now();
SESSIONS.forEach(([daysAgo, project, title, prompt, reply, tools], i) => {
	const hex = [
		"3f9a2c71",
		"b81e4d05",
		"7c2d90ae",
		"e4517b3c",
		"0a6fd218",
		"92c3e7f4",
		"5d08a1b9",
		"c7e36f20",
		"18b4dc57",
		"a2f97e03",
	][i];
	const sid = `${hex}-6c1e-4d2a-9b7f-${hex}${hex.slice(0, 4)}`;
	const cwd = `/home/dev/${project}`;
	let t = now - daysAgo * DAY - (3 + (i % 4)) * 3_600_000;
	const ts = () => {
		t += 40_000;
		return new Date(t).toISOString();
	};
	const model = i % 3 === 0 ? "claude-opus-5-5" : "claude-sonnet-5-5";
	const records = [
		{ type: "ai-title", aiTitle: title, sessionId: sid },
		...startup(sid, cwd, ts()),
		user(sid, cwd, ts(), prompt),
	];
	tools.forEach((tool, k) => {
		records.push(
			assistant(
				sid,
				cwd,
				ts(),
				`${i}_${k}`,
				model,
				k === 0 ? "Looking into it." : "Next step.",
				tool,
				{
					input: 12,
					output: 900 + 300 * k,
					read: k === 0 ? 0 : 38000 + 4000 * k,
					write: k === 0 ? 38400 : 3000,
				},
			),
		);
	});
	records.push(
		assistant(sid, cwd, ts(), `${i}_end`, model, reply, null, {
			input: 8,
			output: 1400,
			read: 52000,
			write: 2500,
		}),
	);
	put(
		`projects/-home-dev-${project}/${sid}.jsonl`,
		`${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
	);
});
console.log(`Demo Claude folder: ${root}`);
