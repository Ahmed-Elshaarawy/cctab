import { dayKey } from "../utils/dates.js";
import { baseName } from "../utils/format.js";
import { type AggregateBy, type AggregateRow, BUCKET_MS } from "./db.js";
import { type CostSummary, emptySummary } from "./pricing.js";

export type GroupBy = "day" | "project" | "model" | "session";

export interface ReportRow {
	key: string;
	label: string;
	summary: CostSummary;
	/** Most recent response timestamp in this group (epoch ms). */
	lastActive: number;
	/** Project folder name, for --by session. */
	project?: string;
}

/** Which SQL grouping feeds each report grouping. Days are built from 15-minute buckets. */
export const SQL_GROUP: Record<GroupBy, AggregateBy> = {
	day: "bucket",
	project: "project",
	model: "model",
	session: "session",
};

export function toSummary(a: AggregateRow): CostSummary {
	return {
		inputTokens: a.inputTokens,
		outputTokens: a.outputTokens,
		cacheWrite5mTokens: a.cacheWrite5mTokens,
		cacheWrite1hTokens: a.cacheWrite1hTokens,
		cacheReadTokens: a.cacheReadTokens,
		cost: a.cost,
		backgroundCost: a.backgroundCost,
		unknownCostEvents: a.unknownCostEvents,
		events: a.events,
	};
}

export function mergeSummaries(rows: CostSummary[]): CostSummary {
	const t = emptySummary();
	for (const s of rows) {
		t.inputTokens += s.inputTokens;
		t.outputTokens += s.outputTokens;
		t.cacheWrite5mTokens += s.cacheWrite5mTokens;
		t.cacheWrite1hTokens += s.cacheWrite1hTokens;
		t.cacheReadTokens += s.cacheReadTokens;
		t.cost += s.cost;
		t.backgroundCost += s.backgroundCost;
		t.unknownCostEvents += s.unknownCostEvents;
		t.events += s.events;
	}
	return t;
}

/** Turns SQL aggregates into labelled, sorted report rows. */
export function buildRows(
	by: GroupBy,
	aggs: AggregateRow[],
	titles?: Map<string, string | null>,
): ReportRow[] {
	let rows: ReportRow[];
	if (by === "day") {
		const days = new Map<string, ReportRow>();
		for (const a of aggs) {
			const key = dayKey(Number(a.key) * BUCKET_MS);
			const row = days.get(key);
			if (row) {
				row.summary = mergeSummaries([row.summary, toSummary(a)]);
				row.lastActive = Math.max(row.lastActive, a.lastActive);
			} else {
				days.set(key, {
					key,
					label: key,
					summary: toSummary(a),
					lastActive: a.lastActive,
				});
			}
		}
		rows = [...days.values()].sort((a, b) => a.key.localeCompare(b.key));
	} else {
		rows = aggs.map((a) => ({
			key: a.key,
			label:
				by === "project"
					? baseName(a.key)
					: by === "session"
						? titles?.get(a.key) || a.key.slice(0, 8)
						: a.key,
			summary: toSummary(a),
			lastActive: a.lastActive,
			...(by === "session" ? { project: baseName(a.project) } : {}),
		}));
		rows.sort(
			(a, b) =>
				b.summary.cost - a.summary.cost || b.summary.events - a.summary.events,
		);
	}
	return rows;
}
