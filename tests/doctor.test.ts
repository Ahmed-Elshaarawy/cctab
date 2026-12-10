import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor.js";
import {
	brokenImports,
	buildReport,
	MEMORY,
	OWN,
	readClaudeConfig,
} from "../src/core/doctor.js";
import {
	type StartupProfile,
	toolSource,
	unifyServerNames,
} from "../src/core/startup.js";
import type { UsageCounts } from "../src/core/usage-of.js";
import { FIXTURE_CLAUDE_DIR } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-doctor-"));
const now = Date.parse("2026-12-10T12:00:00Z");

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

/** Fixtures plus the config files doctor reads: settings, an installed plugin with a hook, your own skill. */
function withConfig() {
	const dir = path.join(tmp(), "claude");
	fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
	const install = path.join(
		dir,
		"plugins",
		"cache",
		"alpha-market",
		"alpha-plugin",
		"1.0.0",
	);
	fs.mkdirSync(path.join(install, "hooks"), { recursive: true });
	fs.writeFileSync(
		path.join(install, "hooks", "hooks.json"),
		JSON.stringify({
			hooks: {
				SessionStart: [
					{
						hooks: [
							{
								type: "command",
								command:
									"node /home/dev/.claude/plugins/cache/alpha-market/alpha-plugin/1.0.0/hooks/start.js",
							},
						],
					},
				],
			},
		}),
	);
	fs.writeFileSync(
		path.join(dir, "plugins", "installed_plugins.json"),
		JSON.stringify({
			version: 2,
			plugins: {
				"alpha-plugin@alpha-market": [{ scope: "user", installPath: install }],
			},
		}),
	);
	fs.writeFileSync(
		path.join(dir, "settings.json"),
		JSON.stringify({
			enabledPlugins: {
				"alpha-plugin@alpha-market": true,
				"old@alpha-market": false,
			},
		}),
	);
	fs.mkdirSync(path.join(dir, "skills", "notes"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "skills", "notes", "SKILL.md"),
		"---\nname: notes\n---\n",
	);
	return dir;
}

describe("cctab doctor", () => {
	it("groups startup context by source next to its use", async () => {
		const out = await runDoctor({ claudeDir: withConfig() }, now, 120);
		expect(out).toMatchSnapshot();
	});

	it("outputs JSON", async () => {
		const json = JSON.parse(
			await runDoctor({ claudeDir: withConfig(), json: true }, now),
		);
		expect(json.baselineTokens).toBe(30010);
		const src = (name: string) =>
			json.sources.find(
				(s: { source: { name: string } }) => s.source.name === name,
			);
		expect(src("alpha-plugin")).toMatchObject({
			source: { kind: "plugin" },
			items: { skill: 3, tool: 1, agent: 1, hook: 1 },
			uses: 1, // the Skill call in session B
			fix: { kind: "disable-plugin", key: "alpha-plugin@alpha-market" },
		});
		expect(src("weather")).toMatchObject({
			source: { kind: "mcp" },
			items: { tool: 2, instructions: 1 },
			uses: 1,
		});
		expect(src("claude.ai Drive")).toMatchObject({
			source: { kind: "connector" },
			uses: 0,
		});
		expect(src(OWN)).toMatchObject({
			items: { skill: 1 },
			uses: 0,
			fix: { kind: "skills-off", skills: ["notes"] },
		});
		expect(src(MEMORY)).toMatchObject({ items: { memory: 2 }, uses: null });
		expect(src("Claude Code")).toMatchObject({
			source: { kind: "built-in" },
			uses: null,
			fix: null,
		});
		expect(json.window).toMatchObject({ days: 30, sessions: 2 });
	});

	it("counts only the --days window and rejects bad input", async () => {
		const json = JSON.parse(
			await runDoctor({ claudeDir: withConfig(), json: true, days: "1" }, now),
		);
		expect(json.window.sessions).toBe(0);
		await expect(
			runDoctor({ claudeDir: withConfig(), days: "0" }, now),
		).rejects.toThrow(/--days/);
		await expect(
			runDoctor({ claudeDir: path.join(tmp(), "none") }, now),
		).rejects.toThrow(/not found/);
	});
});

describe("suggestions", () => {
	const usage = (
		skills: Record<string, number> = {},
		tools: Record<string, number> = {},
	): UsageCounts => ({
		from: 0,
		to: now,
		sessions: 10,
		tools: new Map(Object.entries(tools)),
		skills: new Map(Object.entries(skills)),
		agents: new Map(),
	});
	const profile: StartupProfile = {
		sessionId: "s",
		cwd: null,
		ts: now,
		baselineTokens: 60000,
		hookCommands: [],
		items: [
			{
				kind: "skill",
				name: "big:a",
				source: { kind: "plugin", name: "big" },
				chars: 8000,
			},
			{
				kind: "skill",
				name: "small:a",
				source: { kind: "plugin", name: "small" },
				chars: 400,
			},
			{
				kind: "tool",
				name: "mcp__srv__x",
				source: { kind: "mcp", name: "srv" },
				chars: 6000,
			},
			{
				kind: "skill",
				name: "busy:a",
				source: { kind: "plugin", name: "busy" },
				chars: 8000,
			},
		],
	};
	const config = {
		claudeDir: tmp(),
		plugins: ["big", "small", "busy"].map((n) => ({
			key: `${n}@m`,
			name: n,
			enabledInUserSettings: true,
			installPath: null,
		})),
		pluginHookCommands: new Map(),
		skillOverrides: {},
		disableClaudeAiConnectors: false,
		configuredMcpServers: new Set<string>(),
	};

	it("suggests unused sources over the threshold and rarely used big ones", () => {
		const r = buildReport({
			profile,
			config,
			usage: usage({ "busy:a": 50, "big:a": 1 }),
			days: 30,
		});
		expect(
			r.suggestions.map((s) => `${s.source.name}:${s.reason}:${s.tokens}`),
		).toEqual(["big:rarely-used:2000", "srv:unused:1500"]);
		expect(r.suggestions[1]?.fix).toMatchObject({ kind: "manual" });
		expect(r.measuredTokens).toBe(2000 + 100 + 1500 + 2000);
	});

	it("can't switch off a plugin that settings.json doesn't enable", () => {
		const r = buildReport({
			profile,
			config: { ...config, plugins: [] },
			usage: usage({ "busy:a": 50 }),
			days: 30,
		});
		expect(r.suggestions[0]).toMatchObject({
			source: { name: "big" },
			fix: { kind: "manual" },
		});
	});
});

describe("review fixes", () => {
	const usage = (tools: Record<string, number> = {}): UsageCounts => ({
		from: 0,
		to: now,
		sessions: 10,
		tools: new Map(Object.entries(tools)),
		skills: new Map(),
		agents: new Map(),
	});
	const base = (
		items: StartupProfile["items"],
		cwd: string | null = null,
	): StartupProfile => ({
		sessionId: "s",
		cwd,
		ts: now,
		baselineTokens: 60000,
		hookCommands: ["node /x/hooks/start.js"],
		items,
	});
	const config = (cwd = tmp()) => ({
		claudeDir: cwd,
		plugins: [
			{
				key: "hooky@m",
				name: "hooky",
				enabledInUserSettings: true,
				installPath: null,
			},
		],
		pluginHookCommands: new Map([["hooky", ["node /x/hooks/start.js"]]]),
		skillOverrides: {},
		disableClaudeAiConnectors: false,
		configuredMcpServers: new Set<string>(),
	});
	const hook = (event: string, chars = 4000) => ({
		kind: "hook" as const,
		name: event,
		source: { kind: "hook" as const, name: event },
		chars,
		event,
	});

	it("doesn't credit other hooks' output to a plugin's SessionStart hook", () => {
		const r = buildReport({
			profile: base([hook("UserPromptSubmit")]),
			config: config(),
			usage: usage(),
			days: 30,
		});
		expect(r.sources.map((s) => s.source)).toEqual([
			{ kind: "hook", name: "UserPromptSubmit hooks" },
		]);
		expect(r.suggestions).toEqual([]);
	});

	it("never calls a plugin that only adds hook output unused", () => {
		const r = buildReport({
			profile: base([hook("SessionStart")]),
			config: config(),
			usage: usage(),
			days: 30,
		});
		expect(r.sources[0]).toMatchObject({
			source: { kind: "plugin", name: "hooky" },
			uses: null,
		});
		expect(r.suggestions).toEqual([]);
	});

	it("matches tools of a server whose name has dots to its instructions", () => {
		const items = unifyServerNames([
			{
				kind: "instructions",
				name: "claude.ai monday.com",
				source: { kind: "connector", name: "claude.ai monday.com" },
				chars: 4000,
			},
			{
				kind: "tool",
				name: "mcp__claude_ai_monday_com__get",
				source: toolSource("mcp__claude_ai_monday_com__get"),
				chars: 100,
			},
			{
				kind: "instructions",
				name: "my.server",
				source: { kind: "mcp", name: "my.server" },
				chars: 4000,
			},
		]);
		const r = buildReport({
			profile: base(items),
			config: config(),
			usage: usage({ mcp__claude_ai_monday_com__get: 5, mcp__my_server__x: 3 }),
			days: 30,
		});
		expect(r.sources.map((s) => `${s.source.name}:${s.uses}`).sort()).toEqual([
			"claude.ai monday.com:5",
			"my.server:3",
		]);
		expect(r.suggestions).toEqual([]);
	});

	it("leaves a plugin that project settings switch on to you", () => {
		const cwd = tmp();
		fs.mkdirSync(path.join(cwd, ".claude"));
		fs.writeFileSync(
			path.join(cwd, ".claude", "settings.json"),
			JSON.stringify({ enabledPlugins: { "hooky@m": true } }),
		);
		const items = [
			{
				kind: "skill" as const,
				name: "hooky:a",
				source: { kind: "plugin" as const, name: "hooky" },
				chars: 4000,
			},
		];
		const r = buildReport({
			profile: base(items, cwd),
			config: config(),
			usage: usage(),
			days: 30,
		});
		expect(r.suggestions[0]?.fix).toMatchObject({
			kind: "manual",
			how: expect.stringContaining("settings.json"),
		});
		// Without the project setting, cctab can switch it off.
		const r2 = buildReport({
			profile: base(items, tmp()),
			config: config(),
			usage: usage(),
			days: 30,
		});
		expect(r2.suggestions[0]?.fix).toEqual({
			kind: "disable-plugin",
			key: "hooky@m",
		});
	});
});

describe("brokenImports", () => {
	it("reports missing path-like @imports outside code", () => {
		const dir = tmp();
		fs.writeFileSync(path.join(dir, "exists.md"), "x");
		const file = path.join(dir, "CLAUDE.md");
		fs.writeFileSync(
			file,
			"See @exists.md and @./missing.md and @docs/gone.md.\nMention @alice or @types/node.\n`@inline.md`\n```\n@fenced.md\n```\n",
		);
		expect(
			brokenImports([file, path.join(dir, "nope.md")]).map((b) => b.ref),
		).toEqual(["./missing.md", "docs/gone.md"]);
	});
});

describe("readClaudeConfig", () => {
	it("tolerates a missing or broken config", () => {
		const dir = tmp();
		fs.writeFileSync(path.join(dir, "settings.json"), "{ not json");
		expect(readClaudeConfig(dir)).toMatchObject({
			plugins: [],
			skillOverrides: {},
			disableClaudeAiConnectors: false,
		});
	});
});
