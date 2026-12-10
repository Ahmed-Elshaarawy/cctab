import { describe, expect, it } from "vitest";
import pricingJson from "../pricing.json" with { type: "json" };
import { discoverLogFiles } from "../src/core/discover.js";
import { parseFiles } from "../src/core/parser.js";
import {
	addEvent,
	defaultPricing,
	emptySummary,
	eventCost,
	findModelPrice,
	normalizeModelId,
} from "../src/core/pricing.js";
import { PricingSchema } from "../src/core/pricing-schema.js";
import { EXPECTED, FIXTURE_CLAUDE_DIR } from "./helpers.js";

describe("pricing.json", () => {
	it("is valid against the schema", () => {
		expect(() => PricingSchema.parse(pricingJson)).not.toThrow();
	});

	it("follows the 1.25× / 2× cache-write rule for every model and tier", () => {
		for (const [model, p] of Object.entries(defaultPricing().models)) {
			for (const r of [p, ...(p.tiers ?? [])]) {
				expect(r.cacheWrite5m, model).toBeCloseTo(r.input * 1.25, 6);
				expect(r.cacheWrite1h, model).toBeCloseTo(r.input * 2, 6);
			}
		}
	});
});

describe("model id resolution", () => {
	it.each([
		["claude-opus-5-5", "claude-opus-5-5"],
		["claude-sonnet-4-5-20250929", "claude-sonnet-4-5"],
		["claude-opus-4-5@20251101", "claude-opus-4-5"],
		["us.anthropic.claude-haiku-4-5-20251001-v1:0", "claude-haiku-4-5"],
		["anthropic.claude-opus-5-5", "claude-opus-5-5"],
		["claude-opus-5-5[1m]", "claude-opus-5-5"],
	])("%s → %s", (id, expected) => {
		expect(normalizeModelId(id)).toBe(expected);
		expect(findModelPrice(id)).not.toBeNull();
	});

	it("returns null for unknown models instead of guessing", () => {
		expect(findModelPrice("claude-future-9")).toBeNull();
		expect(findModelPrice("gpt-4")).toBeNull();
	});
});

describe("eventCost on fixtures", async () => {
	const { events } = await parseFiles(discoverLogFiles(FIXTURE_CLAUDE_DIR));

	it.each(Object.entries(EXPECTED))("%s", (msgId, expected) => {
		const e = events.find((ev) => ev.key.startsWith(`${msgId}:`));
		expect(e).toBeDefined();
		if (!e) return;
		const cost = eventCost(e);
		if (expected === null) expect(cost).toBeNull();
		else expect(cost).toBeCloseTo(expected, 10);
	});

	it("sums known costs and counts unknown-model events separately", () => {
		const s = emptySummary();
		for (const e of events) addEvent(s, e, eventCost(e));
		const known = Object.values(
			EXPECTED as Record<string, number | null>,
		).filter((v): v is number => v !== null);
		expect(s.cost).toBeCloseTo(
			known.reduce((a, b) => a + b, 0),
			10,
		);
		expect(s.unknownCostEvents).toBe(1);
		expect(s.events).toBe(7);
	});
});
