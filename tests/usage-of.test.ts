import { describe, expect, it } from "vitest";
import { discoverLogFiles } from "../src/core/discover.js";
import { countUsage } from "../src/core/usage-of.js";
import { FIXTURE_CLAUDE_DIR } from "./helpers.js";

const files = discoverLogFiles(FIXTURE_CLAUDE_DIR);
const all = (m: Map<string, number>) => Object.fromEntries([...m].sort());

describe("countUsage", () => {
	it("counts tools, skills, subagents, and slash commands across main and subagent files", async () => {
		const u = await countUsage(files, 0);
		expect(all(u.tools)).toEqual({
			Read: 1, // one response written as 3 lines counts once
			Skill: 1,
			WebSearch: 1,
			mcp__weather__forecast: 1,
		});
		expect(all(u.skills)).toEqual({ "alpha-plugin:review": 1, model: 1 });
		expect(all(u.agents)).toEqual({});
		expect(u.sessions).toBe(2);
	});

	it("only counts the window", async () => {
		const u = await countUsage(files, Date.parse("2026-12-03T00:00:00Z"));
		expect(all(u.tools)).toEqual({ Skill: 1, mcp__weather__forecast: 1 });
		expect(u.sessions).toBe(1);
		const none = await countUsage(files, 0, Date.parse("2026-01-01T00:00:00Z"));
		expect(none.tools.size).toBe(0);
	});
});
