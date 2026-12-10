import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	pluginFromPath,
	readStartup,
	toolSource,
} from "../src/core/startup.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const fileA = path.join(
	FIXTURE_CLAUDE_DIR,
	"projects",
	"-home-dev-alpha",
	`${SID_A}.jsonl`,
);
const fileB = path.join(
	FIXTURE_CLAUDE_DIR,
	"projects",
	"C--Users-dev-beta",
	`${SID_B}.jsonl`,
);

describe("readStartup", () => {
	it("lists what loaded before the first response, with sources", async () => {
		const p = await readStartup(fileA, ["alpha-plugin"]);
		expect(p).toMatchObject({
			sessionId: SID_A,
			cwd: "/home/dev/alpha",
			baselineTokens: 30010,
		});
		const by = (kind: string) =>
			p?.items
				.filter((i) => i.kind === kind)
				.map((i) => `${i.name} <- ${i.source.kind}:${i.source.name}`);
		expect(by("skill")).toEqual([
			"alpha-plugin:review <- plugin:alpha-plugin",
			"alpha-plugin:deploy <- plugin:alpha-plugin",
			"notes <- standalone:notes",
			"alpha-plugin:changelog <- plugin:alpha-plugin",
		]);
		expect(p?.hookCommands).toEqual([
			"node /home/dev/.claude/plugins/cache/alpha-market/alpha-plugin/1.0.0/hooks/start.js",
		]);
		expect(by("tool")).toEqual([
			"CronCreate <- built-in:Claude Code",
			"mcp__weather__forecast <- mcp:weather",
			"mcp__weather__alerts <- mcp:weather",
			"mcp__plugin_alpha-plugin_db__query <- plugin:alpha-plugin",
			"mcp__claude_ai_Drive__search <- connector:claude.ai Drive",
		]);
		expect(by("instructions")).toEqual([
			"weather <- mcp:weather",
			"claude.ai Drive <- connector:claude.ai Drive",
		]);
		expect(by("agent")).toEqual([
			"general-purpose <- built-in:Claude Code",
			"alpha-plugin:reviewer <- plugin:alpha-plugin",
		]);
		// The hook's command runs from the plugin's folder: it's the plugin's context.
		expect(by("hook")).toEqual(["SessionStart <- plugin:alpha-plugin"]);
		expect(by("memory")).toEqual([
			"/home/dev/.claude/CLAUDE.md <- memory:/home/dev/.claude/CLAUDE.md",
			"/home/dev/alpha/CLAUDE.md <- memory:/home/dev/alpha/CLAUDE.md",
		]);
		// Sizes are the measured text: the first skill entry including its newline.
		expect(p?.items[0]?.chars).toBe(
			"- alpha-plugin:review: Review a change for bugs. Use when asked to review code before merging it into the main branch.\n"
				.length,
		);
	});

	it("still returns the total for a session without attachments", async () => {
		const p = await readStartup(fileB);
		expect(p).toMatchObject({
			sessionId: SID_B,
			baselineTokens: 55100,
			items: [],
		});
	});
});

describe("sources", () => {
	it("splits plugin MCP server names using known plugin names", () => {
		expect(
			toolSource("mcp__plugin_ui-craft_ui-craft__score", ["ui-craft"]),
		).toEqual({ kind: "plugin", name: "ui-craft" });
		expect(toolSource("mcp__plugin_my_plugin_srv__x", ["my_plugin"])).toEqual({
			kind: "plugin",
			name: "my_plugin",
		});
		expect(toolSource("mcp__plugin_unknown_srv__x")).toEqual({
			kind: "plugin",
			name: "unknown",
		});
		expect(toolSource("mcp__claude_ai_Google_Drive__search")).toEqual({
			kind: "connector",
			name: "claude.ai Google Drive",
		});
		expect(toolSource("Read")).toEqual({
			kind: "built-in",
			name: "Claude Code",
		});
	});

	it("finds the plugin a hook runs from", () => {
		expect(
			pluginFromPath(
				'node "C:\\Users\\u\\.claude\\plugins\\cache\\mkt\\superpowers\\5.1\\hooks\\x.js"',
			),
		).toBe("superpowers");
		expect(
			pluginFromPath(
				"bash /home/u/.claude/plugins/marketplaces/mkt/tool/run.sh",
			),
		).toBe("tool");
		expect(pluginFromPath("node /home/u/hooks/mine.js")).toBeNull();
		// A marketplace checkout keeps plugins under plugins/; repo folders aren't plugins.
		expect(
			pluginFromPath(
				"node ~/.claude/plugins/marketplaces/acme/plugins/foo/hooks/s.js",
			),
		).toBe("foo");
		expect(
			pluginFromPath("node ~/.claude/plugins/marketplaces/acme/hooks/s.js", [
				"foo",
			]),
		).toBeNull();
		expect(
			pluginFromPath("node ~/.claude/plugins/cache/acme/plugins/1.0/s.js"),
		).toBe("plugins");
	});
});
