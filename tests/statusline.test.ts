import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { renderPreview, SAMPLE } from "../src/commands/statusline.js";
import { LAST_FULL_INDEX, openDb, setMeta } from "../src/core/db.js";
import { discoverLogFiles, logFileFromPath } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import {
	contextPercent,
	gather,
	gitBranch,
	parseInput,
	type StatusData,
} from "../src/statusline/data.js";
import { planRefresh } from "../src/statusline/refresh.js";
import { renderStatusline } from "../src/statusline/themes.js";
import { DEFAULT_CONFIG, THEMES } from "../src/utils/config.js";
import { visibleWidth } from "../src/utils/format.js";
import { FIXTURE_CLAUDE_DIR, SID_A } from "./helpers.js";

const segments = DEFAULT_CONFIG.statusline.segments;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-sl-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

describe("themes", () => {
	for (const theme of THEMES) {
		it(`${theme} (color)`, () => {
			expect(
				renderStatusline(SAMPLE, { theme, segments, color: true }),
			).toMatchSnapshot();
		});
		it(`${theme} (no color)`, () => {
			const line = renderStatusline(SAMPLE, { theme, segments, color: false });
			expect(line.includes("\u001b[")).toBe(false);
			expect(line).toMatchSnapshot();
		});
	}

	it("colors today's cost by daily budget", () => {
		const over = renderStatusline(
			{ ...SAMPLE, todayCost: 60 },
			{ theme: "minimal", segments, color: true, dailyBudget: 50 },
		);
		expect(over).toContain("\u001b[38;5;203m$60.00");
	});

	it("hides disabled and unavailable segments", () => {
		const data: StatusData = { ...SAMPLE, branch: null, rateLimitPct: null };
		const line = renderStatusline(data, {
			theme: "mono",
			segments: { ...segments, model: false },
			color: false,
		});
		expect(line).toBe("ctx 42% | session $1.84 | today $23.47");
	});

	it("shows a placeholder while the first index is being built", () => {
		const line = renderStatusline(
			{ ...SAMPLE, todayCost: "pending" },
			{ theme: "mono", segments, color: false },
		);
		expect(line).toContain("today …");
	});

	it("drops the least important segments to fit the width, keeping costs", () => {
		const line = renderStatusline(SAMPLE, {
			theme: "minimal",
			segments,
			color: true,
			width: 40,
		});
		expect(visibleWidth(line)).toBeLessThanOrEqual(40);
		expect(line).toContain("$1.84");
		expect(line).not.toContain("main");
	});

	it("preview renders every theme", () => {
		const out = renderPreview(false);
		for (const theme of THEMES) expect(out).toContain(theme);
	});
});

describe("stdin parsing", () => {
	it("tolerates garbage and partial input", () => {
		expect(parseInput("not json")).toEqual({});
		expect(parseInput("42")).toEqual({});
		expect(gather(parseInput("{}"), null)).toMatchObject({
			model: null,
			sessionCost: null,
			todayCost: "pending",
		});
	});

	it("computes context % from current_usage when used_percentage is missing", () => {
		const input = parseInput(
			JSON.stringify({
				context_window: {
					context_window_size: 200000,
					used_percentage: null,
					current_usage: {
						input_tokens: 10000,
						cache_read_input_tokens: 30000,
						cache_creation_input_tokens: 10000,
					},
				},
			}),
		);
		expect(contextPercent(input)).toBe(25);
	});

	it("reads the real fixture input", () => {
		const raw = fs.readFileSync(
			path.join(path.dirname(FIXTURE_CLAUDE_DIR), "statusline-input.json"),
			"utf8",
		);
		expect(gather(parseInput(raw), null)).toMatchObject({
			model: "Opus 5.5",
			sessionCost: 1.2345,
			contextPct: 8.4,
			rateLimitPct: 23.5,
		});
	});
});

describe("today's cost from the index", () => {
	it("sums only responses since local midnight", async () => {
		const db = openDb(
			path.join(process.env.CCTAB_CACHE_DIR as string, "index.sqlite"),
		);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const data = gather({}, db, new Date("2026-12-01T20:00:00Z"));
		expect(data.todayCost).toBeCloseTo(0.02602 + 0.0202 + 0.07525, 10);
	});
});

describe("gitBranch", () => {
	it("reads a branch from .git/HEAD in a parent folder", () => {
		const repo = tmp();
		fs.mkdirSync(path.join(repo, ".git"));
		fs.writeFileSync(
			path.join(repo, ".git", "HEAD"),
			"ref: refs/heads/feat/x\n",
		);
		fs.mkdirSync(path.join(repo, "src", "deep"), { recursive: true });
		expect(gitBranch(path.join(repo, "src", "deep"))).toBe("feat/x");
	});

	it("follows a worktree's .git file and shows detached HEADs as a short sha", () => {
		const root = tmp();
		const gitdir = path.join(root, "main-repo", ".git", "worktrees", "wt");
		fs.mkdirSync(gitdir, { recursive: true });
		fs.writeFileSync(
			path.join(gitdir, "HEAD"),
			"0123456789abcdef0123456789abcdef01234567\n",
		);
		const wt = path.join(root, "wt");
		fs.mkdirSync(wt);
		fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${gitdir}\n`);
		expect(gitBranch(wt)).toBe("0123456");
	});

	it("stops at the nearest .git even when it is unreadable", () => {
		const repo = tmp();
		fs.mkdirSync(path.join(repo, ".git")); // no HEAD inside
		expect(gitBranch(repo)).toBeNull();
	});
});

describe("planRefresh", () => {
	it("asks for a full build when there is no index", () => {
		expect(planRefresh(null, undefined)).toEqual({ kind: "full" });
	});

	it("refreshes just the transcript when only it changed", async () => {
		const claudeDir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, claudeDir, { recursive: true });
		const transcript = path.join(
			claudeDir,
			"projects",
			"-home-dev-alpha",
			`${SID_A}.jsonl`,
		);
		const db = openDb(
			path.join(process.env.CCTAB_CACHE_DIR as string, "index.sqlite"),
		);
		await updateIndex(db, discoverLogFiles(claudeDir));
		const now = Date.now();
		setMeta(db, LAST_FULL_INDEX, String(now));
		expect(planRefresh(db, transcript, now)).toEqual({ kind: "none" });

		fs.appendFileSync(transcript, "\n");
		expect(planRefresh(db, transcript, now)).toEqual({
			kind: "file",
			path: transcript,
		});

		await updateIndex(db, [logFileFromPath(transcript)]);
		expect(planRefresh(db, transcript, now)).toEqual({ kind: "none" });
		expect(planRefresh(db, transcript, now + 10 * 60_000)).toEqual({
			kind: "full",
		});
	});
});
