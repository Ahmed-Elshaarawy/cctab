import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runUsage } from "../src/commands/usage.js";
import { aggregate, openDb } from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import { ALL_TIME } from "../src/utils/dates.js";
import { BACKGROUND_A, EXPECTED, FIXTURE_CLAUDE_DIR } from "./helpers.js";

// Fixture events fall on 2026-11-30, 12-01 and 12-05 (UTC; tests run with TZ=UTC).
const now = new Date("2026-12-05T18:00:00Z");
const run = (opts: Parameters<typeof runUsage>[0], width = 200) =>
	runUsage({ claudeDir: FIXTURE_CLAUDE_DIR, ...opts }, now, width);

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = fs.mkdtempSync(
		path.join(os.tmpdir(), "cctab-usage-"),
	);
});

const transcriptTotal = Object.values(
	EXPECTED as Record<string, number | null>,
).reduce<number>((a, b) => a + (b ?? 0), 0);
const knownTotal = transcriptTotal + BACKGROUND_A;

describe("SQL aggregation", () => {
	it("matches the per-response pricing math", async () => {
		const db = openDb(
			path.join(process.env.CCTAB_CACHE_DIR as string, "index.sqlite"),
		);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const [all] = aggregate(db, ALL_TIME);
		expect(all?.cost).toBeCloseTo(knownTotal, 10);
		expect(all?.backgroundCost).toBeCloseTo(BACKGROUND_A, 10);
		expect(all?.unknownCostEvents).toBe(1);
		expect(all?.events).toBe(7); // background rows are not responses
		const [transcripts] = aggregate(db, { ...ALL_TIME, background: false });
		expect(transcripts?.cost).toBeCloseTo(transcriptTotal, 10);
	});

	it("re-prices stored costs when pricing.json changes", async () => {
		const dbPath = path.join(
			process.env.CCTAB_CACHE_DIR as string,
			"index.sqlite",
		);
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		db.exec(
			"UPDATE events SET cost = 999; UPDATE meta SET value = 'stale' WHERE key = 'pricing_version';",
		);
		db.close();
		const [all] = aggregate(openDb(dbPath), ALL_TIME);
		expect(all?.cost).toBeCloseTo(knownTotal, 10);
	});
});

describe("cctab usage", () => {
	it("default: today / 7d / 30d / all time", async () => {
		expect(await run({})).toMatchSnapshot();
	});

	it("--by day", async () => {
		expect(await run({ by: "day" })).toMatchSnapshot();
	});

	it("--by model", async () => {
		expect(await run({ by: "model" })).toMatchSnapshot();
	});

	it("--by project", async () => {
		expect(await run({ by: "project" })).toMatchSnapshot();
	});

	it("--by session uses AI titles when present", async () => {
		const out = await run({ by: "session" });
		expect(out).toContain("Fixture session alpha");
		expect(out).toMatchSnapshot();
	});

	it("--project filters by path substring", async () => {
		const out = await run({ by: "project", project: "alpha" });
		expect(out).toContain("alpha");
		expect(out).not.toContain("beta");
	});

	it("--since / --until restricts the range", async () => {
		const out = await run({
			by: "day",
			since: "2026-12-01",
			until: "2026-12-01",
		});
		expect(out).toContain("2026-12-01");
		expect(out).not.toContain("2026-12-05");
		expect(out).not.toContain("2026-11-30");
	});

	it("drops low-priority columns on narrow terminals but keeps cost", async () => {
		const out = await run({}, 40);
		for (const line of out.split("\n").slice(0, 6))
			expect(line.length).toBeLessThanOrEqual(40);
		expect(out).toContain("Cost");
		expect(out).not.toContain("Cache read");
	});

	it("--json reports null cost for unknown models and keeps tokens", async () => {
		const json = JSON.parse(await run({ by: "model", json: true }));
		const unknown = json.rows.find(
			(r: { key: string }) => r.key === "claude-future-9",
		);
		expect(unknown).toMatchObject({
			cost: null,
			costComplete: false,
			tokens: { input: 100, output: 100 },
		});
		expect(json.total.cost).toBeCloseTo(knownTotal, 6);
	});

	it("prints no ANSI codes under NO_COLOR", async () => {
		expect((await run({})).includes("\u001b[")).toBe(false);
	});

	it("rejects bad arguments with a clear message", async () => {
		await expect(run({ by: "week" })).rejects.toThrow(/--by must be one of/);
		await expect(run({ since: "nope" })).rejects.toThrow(/Invalid date/);
		await expect(run({ limit: "0" })).rejects.toThrow(/--limit/);
	});

	it("says so when there is no usage", async () => {
		expect(await run({ project: "no-such-project" })).toMatch(
			/No Claude Code usage/,
		);
	});
});

describe("date range without --by", () => {
	it("shows a daily breakdown of the range instead of ignoring it", async () => {
		const out = await runUsage(
			{ claudeDir: FIXTURE_CLAUDE_DIR, since: "2026-12-05" },
			new Date("2026-12-10T12:00:00Z"),
			120,
		);
		expect(out).toContain("2026-12-05");
		expect(out).not.toContain("2026-12-01");
		expect(out).not.toContain("All time");
	});
});
