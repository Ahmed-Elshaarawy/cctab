import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import { toolUses } from "../src/core/parser.js";
import { countUsage } from "../src/core/usage-of.js";
import type { Database } from "../src/utils/sqlite.js";
import { FIXTURE_CLAUDE_DIR } from "./helpers.js";

let db: Database;
beforeAll(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-uses-"));
	db = openDb(path.join(dir, "index.sqlite"));
	await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
});

const all = (m: Map<string, number>) => Object.fromEntries([...m].sort());

describe("countUsage (from the index)", () => {
	it("counts tools, skills, subagents, and slash commands across main and subagent files", () => {
		const u = countUsage(db, 0);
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

	it("only counts the window", () => {
		const u = countUsage(db, Date.parse("2026-12-03T00:00:00Z"));
		expect(all(u.tools)).toEqual({ Skill: 1, mcp__weather__forecast: 1 });
		expect(u.sessions).toBe(1);
		expect(
			countUsage(db, 0, Date.parse("2026-01-01T00:00:00Z")).tools.size,
		).toBe(0);
	});

	it("is rebuilt when a transcript is rewritten", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-uses-"));
		fs.cpSync(FIXTURE_CLAUDE_DIR, path.join(dir, "claude"), {
			recursive: true,
		});
		const fresh = openDb(path.join(dir, "index.sqlite"));
		const files = () => discoverLogFiles(path.join(dir, "claude"));
		await updateIndex(fresh, files());
		const b = files().find((f) => f.path.includes("beta"));
		fs.writeFileSync(b?.path as string, "");
		await updateIndex(fresh, files());
		expect(all(countUsage(fresh, 0).tools)).toEqual({ Read: 1, WebSearch: 1 });
	});
});

describe("toolUses", () => {
	it("names the skill or subagent a call starts, never its input", () => {
		const rec = {
			message: {
				content: [
					{ type: "text", text: "hi" },
					{
						type: "tool_use",
						id: "t1",
						name: "Skill",
						input: { skill: "/x:review", args: "secret" },
					},
					{
						type: "tool_use",
						id: "t2",
						name: "Agent",
						input: { prompt: "secret" },
					},
					{
						type: "tool_use",
						id: "t3",
						name: "Task",
						input: { subagent_type: "Explore" },
					},
					{ type: "tool_use", name: "NoId" },
				],
			},
		};
		expect(toolUses(rec, "s", 1).map((u) => `${u.kind}:${u.name}`)).toEqual([
			"tool:Skill",
			"skill:x:review",
			"tool:Agent",
			"agent:general-purpose",
			"tool:Task",
			"agent:Explore",
		]);
		expect(JSON.stringify(toolUses(rec, "s", 1))).not.toContain("secret");
		expect(toolUses({ message: { content: "text" } }, "s", 1)).toEqual([]);
	});
});
