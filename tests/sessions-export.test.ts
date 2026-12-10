import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runSessionsExport } from "../src/commands/sessions-export.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-export-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

const opts = { claudeDir: FIXTURE_CLAUDE_DIR };

describe("cctab sessions export", () => {
	it("writes the conversation as Markdown", async () => {
		const { text } = await runSessionsExport("alpha", opts);
		expect(text).toMatchSnapshot();
	});

	it("can add thinking and subagents, or drop tool calls", async () => {
		const { text } = await runSessionsExport(SID_A, {
			...opts,
			thinking: true,
			subagents: true,
			tools: false,
		});
		expect(text).toContain(
			"> The login test probably races the session timeout.",
		);
		expect(text).toContain("## Subagent: agent-aaaa1111");
		expect(text).toContain("### You · ");
		expect(text).toContain("Search the docs for the session timeout setting");
		expect(text).not.toContain("🔧");
	});

	it("writes JSON, picking the format from the file name, and won't overwrite by accident", async () => {
		const file = path.join(tmp(), "out", "session.json");
		const res = await runSessionsExport(SID_B, { ...opts, output: file });
		expect(res.path).toBe(file);
		const json = JSON.parse(fs.readFileSync(file, "utf8"));
		expect(json.session.id).toBe(SID_B);
		expect(json.entries[0]).toEqual({
			kind: "prompt",
			text: "Explain the café pricing table",
			images: 0,
			time: "2026-12-05T10:00:00.000Z",
		});
		expect(json.subagents).toBeUndefined();
		await expect(
			runSessionsExport(SID_B, { ...opts, output: file }),
		).rejects.toThrow(/already exists/);
		await runSessionsExport(SID_B, {
			...opts,
			output: file,
			force: true,
			format: "md",
		});
		expect(fs.readFileSync(file, "utf8")).toMatch(/^# Claude Code session/);
	});

	it("explains a deleted transcript and rejects unknown formats", async () => {
		await expect(
			runSessionsExport(SID_B, { ...opts, format: "pdf" }),
		).rejects.toThrow(/md or json/);
		const dir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
		await runSessionsExport(SID_B, { claudeDir: dir });
		fs.rmSync(
			path.join(dir, "projects", "C--Users-dev-beta", `${SID_B}.jsonl`),
		);
		await expect(runSessionsExport(SID_B, { claudeDir: dir })).rejects.toThrow(
			/transcript of this session is gone/,
		);
	});
});

describe("export helpers", () => {
	it("groups tool calls and keeps backticks in commands intact", async () => {
		const { exportMarkdown } = await import(
			"../src/commands/sessions-export.js"
		);
		const base = { uuid: "u", ts: 0, sidechain: false };
		const md = exportMarkdown(
			{
				id: "x",
				title: "T",
				project: "/p",
				projectDir: "",
				branch: null,
				firstActive: 0,
				lastActive: 0,
				prompts: 1,
				responses: 1,
				cost: 0,
				backgroundCost: 0,
				unknownCostEvents: 0,
				subagents: 0,
			},
			[
				{
					agent: null,
					entries: [
						{ ...base, kind: "command", name: "!", args: "echo `date`" },
						{ ...base, kind: "tool", name: "Read", summary: "/a" },
						{ ...base, kind: "tool", name: "Bash", summary: "ls `pwd`" },
					],
				},
			],
		);
		expect(md).toContain("`` ! echo `date` ``");
		expect(md).toContain("- 🔧 `Read` /a\n- 🔧 `Bash` ls 'pwd'");
	});
});
