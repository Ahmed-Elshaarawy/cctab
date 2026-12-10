// No zod here: this module is on the statusline's hot path.
// pricing.json is validated by tests/pricing.test.ts (see core/pricing-schema.ts).
import bundled from "../../pricing.json" with { type: "json" };
import type { TokenTotals, UsageEvent } from "./types.js";

export interface Rates {
	input: number;
	output: number;
	cacheWrite5m: number;
	cacheWrite1h: number;
	cacheRead: number;
}

export interface ModelPrice extends Rates {
	fastMultiplier?: number;
	tiers?: (Rates & { aboveInputTokens: number })[];
}

export interface Pricing {
	updated: string;
	webSearchPerRequest: number;
	models: Record<string, ModelPrice>;
}

export function defaultPricing(): Pricing {
	return bundled as Pricing;
}

/** Fingerprint of the price table; stored costs are recomputed when it changes. */
export function pricingVersion(pricing: Pricing = defaultPricing()): string {
	const text = JSON.stringify(pricing);
	let h = 0x811c9dc5; // FNV-1a
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return `${pricing.updated}-${(h >>> 0).toString(16)}`;
}

const PER_TOKEN = 1e-6;

/**
 * Finds the price entry for a model id. Exact match first, then normalized forms:
 * provider prefixes (`anthropic.`, `us.anthropic.`), `@date` / `-YYYYMMDD` / `-v1:0` suffixes.
 */
export function findModelPrice(
	model: string,
	pricing: Pricing = defaultPricing(),
): ModelPrice | null {
	const direct = pricing.models[model];
	if (direct) return direct;
	const normalized = normalizeModelId(model);
	return pricing.models[normalized] ?? null;
}

export function normalizeModelId(model: string): string {
	return model
		.toLowerCase()
		.replace(/^(?:[a-z]{2}\.)?anthropic\./, "")
		.replace(/-v\d+(?::\d+)?$/, "")
		.replace(/@\d{8}$/, "")
		.replace(/-\d{8}$/, "")
		.replace(/\[1m\]$/, "");
}

/** Cost of one API response in USD, or null when the model has no known price. */
export function eventCost(
	e: UsageEvent,
	pricing: Pricing = defaultPricing(),
): number | null {
	const p = findModelPrice(e.model, pricing);
	if (!p) return null;
	const promptTokens =
		e.inputTokens +
		e.cacheReadTokens +
		e.cacheWrite5mTokens +
		e.cacheWrite1hTokens;
	// Tiers are chosen per request by total prompt size; the highest threshold exceeded wins.
	const tier = (p.tiers ?? [])
		.filter((t) => promptTokens > t.aboveInputTokens)
		.sort((a, b) => b.aboveInputTokens - a.aboveInputTokens)[0];
	const r = tier ?? p;
	const mult = e.fast ? (p.fastMultiplier ?? 1) : 1;
	const tokens =
		e.inputTokens * r.input +
		e.outputTokens * r.output +
		e.cacheWrite5mTokens * r.cacheWrite5m +
		e.cacheWrite1hTokens * r.cacheWrite1h +
		e.cacheReadTokens * r.cacheRead;
	return (
		tokens * PER_TOKEN * mult +
		e.webSearchRequests * pricing.webSearchPerRequest
	);
}

/** Aggregate of many events. `cost` excludes unknown-model events; `unknownCostEvents` counts them. */
export interface CostSummary extends TokenTotals {
	cost: number;
	/** Part of cost from background calls (Claude Code's own totals minus transcripts). */
	backgroundCost: number;
	unknownCostEvents: number;
	events: number;
}

export const emptySummary = (): CostSummary => ({
	inputTokens: 0,
	outputTokens: 0,
	cacheWrite5mTokens: 0,
	cacheWrite1hTokens: 0,
	cacheReadTokens: 0,
	cost: 0,
	backgroundCost: 0,
	unknownCostEvents: 0,
	events: 0,
});

export function addEvent(
	s: CostSummary,
	e: UsageEvent,
	cost: number | null,
): void {
	s.inputTokens += e.inputTokens;
	s.outputTokens += e.outputTokens;
	s.cacheWrite5mTokens += e.cacheWrite5mTokens;
	s.cacheWrite1hTokens += e.cacheWrite1hTokens;
	s.cacheReadTokens += e.cacheReadTokens;
	s.events++;
	if (cost === null) s.unknownCostEvents++;
	else s.cost += cost;
}
