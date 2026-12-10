import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runUsage } from "../src/commands/usage.js";
import { aggregate, openDb, sessionMeta } from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import { checkPrices } from "../src/core/price-check.js";
import { defaultPricing } from "../src/core/pricing.js";
import { ALL_TIME } from "../src/utils/dates.js";
import { FIXTURE_CLAUDE_DIR, SID_A } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-rec-"));
let dbPath: string;

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
	dbPath = path.join(process.env.CCTAB_CACHE_DIR, "index.sqlite");
});

/** A copy of the fixtures with extra lines appended to session A's transcript. */
function fixturesWith(...lines: object[]): string {
	const dir = path.join(tmp(), "claude");
	fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
	const file = path.join(dir, "projects", "-home-dev-alpha", `${SID_A}.jsonl`);
	fs.appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
	return dir;
}

const costState = (startTime: number, total: number, modelUsage = {}) => ({
	type: "cost-state",
	sessionId: SID_A,
	totalCostUSD: total,
	startTime,
	modelUsage,
});

describe("background cost from Claude Code's totals", () => {
	it("adds a resumed process's totals instead of replacing the first", async () => {
		// A second process (after /resume) restarts at $0 and reports $0.02 more Haiku background.
		const dir = fixturesWith(
			costState(1795000999999, 0.02, {
				"claude-haiku-5-5": { costUSD: 0.02, inputTokens: 200000 },
			}),
		);
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(dir));
		expect(sessionMeta(db).get(SID_A)?.reportedCost).toBeCloseTo(0.25551, 10);
		expect(aggregate(db, ALL_TIME)[0]?.backgroundCost).toBeCloseTo(0.03, 10);
	});

	it("keeps the largest total when a process's records arrive out of order", async () => {
		const dir = fixturesWith(
			costState(1795000000000, 0.1, {
				"claude-haiku-5-5": { costUSD: 0.05 },
			}),
		);
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(dir));
		expect(sessionMeta(db).get(SID_A)?.reportedCost).toBeCloseTo(0.23551, 10);
	});

	it("uses the session total from old records without a per-model breakdown", async () => {
		const dir = fixturesWith(costState(1795000999999, 0.05));
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(dir));
		const rows = aggregate(db, ALL_TIME, "model");
		// Any total-only record switches the session to total-level accounting: one
		// "background" row for everything Claude Code reported beyond the transcripts.
		const bg = rows.find((r) => r.key === "background");
		const reported = 0.23551 + 0.05;
		const transcripts = 0.22551;
		expect(bg?.cost).toBeCloseTo(reported - transcripts, 10);
	});

	it("ignores a new process's $0 record without models", async () => {
		const dir = fixturesWith(costState(1795000999999, 0));
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(dir));
		const models = aggregate(db, ALL_TIME, "model").map((r) => r.key);
		expect(models).not.toContain("background");
		expect(aggregate(db, ALL_TIME)[0]?.backgroundCost).toBeCloseTo(0.01, 10);
	});

	it("never subtracts when transcripts show more than Claude Code reported", async () => {
		const dir = fixturesWith(
			costState(1795000999999, 0, { "claude-opus-5-5": { costUSD: 0 } }),
		);
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(dir));
		expect(aggregate(db, ALL_TIME)[0]?.backgroundCost).toBeCloseTo(0.01, 10);
	});

	it("survives re-pricing", async () => {
		let db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		db.exec("UPDATE meta SET value = 'stale' WHERE key = 'pricing_version'");
		db.close();
		db = openDb(dbPath);
		expect(aggregate(db, ALL_TIME)[0]?.backgroundCost).toBeCloseTo(0.01, 10);
	});
});

describe("price check", () => {
	it("verifies exact prices and explains tiered ones", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const checks = Object.fromEntries(checkPrices(db).map((c) => [c.model, c]));
		expect(checks["claude-opus-5-5"]?.status).toBe("verified");
		expect(checks["claude-haiku-5-5"]?.status).toBe("consistent"); // >100K tier
		expect(checks["claude-sonnet-5-5"]?.status).toBe("unchecked");
		expect(checks["claude-future-9"]?.status).toBe("no-price");
	});

	it("flags a price that is too low or too high", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const pricing = structuredClone(defaultPricing());
		const opus = pricing.models["claude-opus-5-5"];
		if (!opus) throw new Error("fixture model missing");
		opus.output = 10; // half the real price
		expect(
			checkPrices(db, pricing).find((c) => c.model === "claude-opus-5-5")
				?.status,
		).toBe("too-low");
		opus.output = 40;
		expect(
			checkPrices(db, pricing).find((c) => c.model === "claude-opus-5-5")
				?.status,
		).toBe("too-high");
	});
});

describe("plan comparison", () => {
	it("compares this month's API-equivalent cost with the configured plan price", async () => {
		fs.writeFileSync(
			path.join(process.env.CCTAB_CONFIG_DIR as string, "config.json"),
			JSON.stringify({ planMonthlyUSD: 0.1 }),
		);
		const out = await runUsage(
			{ claudeDir: FIXTURE_CLAUDE_DIR },
			new Date("2026-12-10T12:00:00Z"),
			120,
		);
		// December: session B ($0.08528) + Dec 1 part of session A.
		expect(out).toMatch(
			/This month: \$0\.\d\d at API prices on your \$0\.10\/month plan \(\d\.\d× its price\)/,
		);
		const json = JSON.parse(
			await runUsage(
				{ claudeDir: FIXTURE_CLAUDE_DIR, json: true },
				new Date("2026-12-10T12:00:00Z"),
			),
		);
		expect(json.plan.monthlyUSD).toBe(0.1);
	});

	it("--transcripts-only leaves out background calls", async () => {
		const json = JSON.parse(
			await runUsage({
				claudeDir: FIXTURE_CLAUDE_DIR,
				json: true,
				transcriptsOnly: true,
			}),
		);
		const all = json.periods.at(-1);
		expect(all.backgroundCost).toBe(0);
		expect(all.cost).toBeCloseTo(0.31079, 6);
	});
});
