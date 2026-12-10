// Checks pricing.json against Claude Code's own cost figures on this machine.
//
// cost-state records carry, per model, Claude Code's token counts and the cost it computed. Pricing
// those token counts with pricing.json should give the same number. Long-context tiers and fast
// mode are applied per request, which totals can't show, so they widen the accepted range.
import type { Database } from "../utils/sqlite.js";
import {
	defaultPricing,
	findModelPrice,
	type ModelPrice,
	type Pricing,
	type Rates,
} from "./pricing.js";

export type PriceStatus =
	| "verified" // matches Claude Code exactly
	| "consistent" // within what long-context tiers / fast mode can explain
	| "too-low" // Claude Code charged more than our highest possible rate
	| "too-high" // Claude Code charged less than our base rate
	| "no-price" // model missing from pricing.json
	| "unchecked"; // seen in transcripts, but Claude Code reported no totals for it

export interface PriceCheck {
	model: string;
	status: PriceStatus;
	/** Claude Code's reported cost for this model, summed over all sessions. */
	reportedCost: number | null;
	/** pricing.json applied to Claude Code's token counts (base rates). */
	computedCost: number | null;
	/** Highest cost the tiers / fast multiplier could produce. */
	maxCost: number | null;
	sessions: number;
	responses: number;
}

const TOLERANCE = 0.002;

interface TokenRow {
	model: string;
	cost: number;
	input: number;
	output: number;
	cw5m: number;
	cw1h: number;
	cr: number;
	web: number;
	sessions: number;
}

const apply = (r: Rates, t: TokenRow, webPrice: number): number =>
	(t.input * r.input +
		t.output * r.output +
		t.cw5m * r.cacheWrite5m +
		t.cw1h * r.cacheWrite1h +
		t.cr * r.cacheRead) /
		1e6 +
	t.web * webPrice;

function maxRates(p: ModelPrice): Rates {
	const all: Rates[] = [p, ...(p.tiers ?? [])];
	const max = (k: keyof Rates) => Math.max(...all.map((r) => r[k]));
	return {
		input: max("input"),
		output: max("output"),
		cacheWrite5m: max("cacheWrite5m"),
		cacheWrite1h: max("cacheWrite1h"),
		cacheRead: max("cacheRead"),
	};
}

export function checkPrices(
	db: Database,
	pricing: Pricing = defaultPricing(),
): PriceCheck[] {
	// Per session and model, so fast mode only widens the range where transcripts show it was used.
	const perSession = db
		.prepare(
			`SELECT r.model, SUM(r.cost) AS cost, SUM(r.input) AS input, SUM(r.output) AS output,
				SUM(r.cw5m) AS cw5m, SUM(r.cw1h) AS cw1h, SUM(r.cr) AS cr, SUM(r.web) AS web, 1 AS sessions,
				EXISTS (SELECT 1 FROM events e WHERE e.session_id = r.session_id AND e.fast = 1) AS fast
			FROM reported r WHERE r.model <> '' GROUP BY r.session_id, r.model`,
		)
		.all() as unknown as (TokenRow & { fast: number })[];
	const responses = new Map(
		(
			db
				.prepare(
					"SELECT model, COUNT(*) AS n FROM events WHERE background = 0 GROUP BY model",
				)
				.all() as { model: string; n: number }[]
		).map((r) => [r.model, r.n]),
	);

	const byModel = new Map<
		string,
		{ cost: number; computed: number; max: number; sessions: number }
	>();
	for (const t of perSession) {
		const price = findModelPrice(t.model, pricing);
		const m = byModel.get(t.model) ?? {
			cost: 0,
			computed: 0,
			max: 0,
			sessions: 0,
		};
		m.cost += t.cost;
		m.sessions++;
		if (price) {
			m.computed += apply(price, t, pricing.webSearchPerRequest);
			// Tiers always widen the range: background calls (e.g. compaction) can be long-context
			// without ever appearing in a transcript.
			m.max +=
				apply(maxRates(price), t, pricing.webSearchPerRequest) *
				(t.fast ? (price.fastMultiplier ?? 1) : 1);
		}
		byModel.set(t.model, m);
	}

	const out: PriceCheck[] = [];
	for (const [model, t] of byModel) {
		const price = findModelPrice(model, pricing);
		const base = {
			model,
			reportedCost: t.cost,
			sessions: t.sessions,
			responses: responses.get(model) ?? 0,
		};
		responses.delete(model);
		if (!price) {
			out.push({
				...base,
				status: "no-price",
				computedCost: null,
				maxCost: null,
			});
			continue;
		}
		const { computed, max } = t;
		let status: PriceStatus;
		const near = (a: number, b: number) =>
			Math.abs(a - b) <= Math.max(1e-6, TOLERANCE * Math.max(a, b));
		if (near(t.cost, computed)) status = "verified";
		else if (t.cost < computed) status = "too-high";
		else if (t.cost <= max * (1 + TOLERANCE)) status = "consistent";
		else status = "too-low";
		out.push({ ...base, status, computedCost: computed, maxCost: max });
	}
	for (const [model, n] of responses) {
		if (model === "<synthetic>") continue;
		const known = findModelPrice(model, pricing) !== null;
		out.push({
			model,
			status: known ? "unchecked" : "no-price",
			reportedCost: null,
			computedCost: null,
			maxCost: null,
			sessions: 0,
			responses: n,
		});
	}
	return out.sort(
		(a, b) =>
			(b.reportedCost ?? -1) - (a.reportedCost ?? -1) ||
			b.responses - a.responses,
	);
}
