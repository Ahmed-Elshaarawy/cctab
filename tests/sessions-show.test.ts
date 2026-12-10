import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	planResume,
	resumeCommandLine,
	runSessionsShow,
} from "../src/commands/sessions-show.js";
import { formatDuration } from "../src/utils/format.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-show-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

const opts = { claudeDir: FIXTURE_CLAUDE_DIR };

describe("cctab sessions show", () => {
	it("shows details, cost per model, and the first prompt", async () => {
		const out = await runSessionsShow("alpha", opts, 100);
		// The transcript path depends on where the repo lives: compare everything else.
		expect(
			out.replace(/Transcript\s+.*/, "Transcript <path>"),
		).toMatchSnapshot();
	});

	it("outputs JSON", async () => {
		const json = JSON.parse(
			await runSessionsShow(SID_B, { ...opts, json: true }),
		);
		expect(json).toMatchObject({
			id: SID_B,
			transcriptOnDisk: true,
			firstPrompt: "Explain the café pricing table",
			costComplete: false,
		});
		expect(
			json.models.find((m: { model: string }) => m.model === "claude-future-9")
				.cost,
		).toBeNull();
	});

	it("says when Claude Code has deleted the transcript, keeping the usage", async () => {
		const dir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
		await runSessionsShow(SID_B, { claudeDir: dir }); // index it
		fs.rmSync(
			path.join(dir, "projects", "C--Users-dev-beta", `${SID_B}.jsonl`),
		);
		const out = await runSessionsShow(SID_B, { claudeDir: dir }, 200);
		expect(out).toContain("deleted by Claude Code");
		expect(out).toContain("$0.09*");
		expect(out).not.toContain("First prompt");
	});
});

describe("cctab sessions resume", () => {
	it("plans claude --resume in the session's folder", async () => {
		const dir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
		// Point session A at a folder that exists on this machine.
		const project = path.join(tmp(), "my project");
		fs.mkdirSync(project);
		const file = path.join(
			dir,
			"projects",
			"-home-dev-alpha",
			`${SID_A}.jsonl`,
		);
		fs.writeFileSync(
			file,
			fs
				.readFileSync(file, "utf8")
				.replaceAll(
					'"cwd":"/home/dev/alpha"',
					`"cwd":${JSON.stringify(project)}`,
				),
		);
		const plan = await planResume("alpha", { claudeDir: dir });
		expect(plan).toMatchObject({
			id: SID_A,
			cwd: project,
			command: "claude",
			args: ["--resume", SID_A],
		});
		expect(resumeCommandLine(plan, "linux")).toBe(
			`cd "${project}" && claude --resume ${SID_A}`,
		);
		expect(resumeCommandLine(plan, "win32")).toBe(
			`cd /d "${project}" && claude --resume ${SID_A}`,
		);
	});

	it("refuses when the project folder is gone", async () => {
		await expect(planResume(SID_A, opts)).rejects.toThrow(
			/no longer exists: \/home\/dev\/alpha/,
		);
	});
});

describe("formatDuration", () => {
	it("picks a readable unit", () => {
		expect(formatDuration(-5)).toBe("0 s");
		expect(formatDuration(45_000)).toBe("45 s");
		expect(formatDuration(23 * 60_000)).toBe("23 min");
		expect(formatDuration(125 * 60_000)).toBe("2 h 5 min");
		expect(formatDuration(2 * 3_600_000)).toBe("2 h");
		expect(formatDuration(76 * 3_600_000)).toBe("3 d 4 h");
		expect(formatDuration(48 * 3_600_000)).toBe("2 d");
	});
});
