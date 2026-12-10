import type { Command } from "commander";
import { aggregate, sessionMeta } from "../core/db.js";
import { type CostSummary, emptySummary } from "../core/pricing.js";
import {
	buildRows,
	type GroupBy,
	mergeSummaries,
	type ReportRow,
	SQL_GROUP,
	toSummary,
} from "../core/report.js";
import { c as pc } from "../utils/colors.js";
import { readConfig } from "../utils/config.js";
import {
	ALL_TIME,
	dayKey,
	lastDays,
	rangeFromArgs,
	type TimeRange,
} from "../utils/dates.js";
import { formatCost, formatTokens } from "../utils/format.js";
import type { Database } from "../utils/sqlite.js";
import { type Column, renderTable } from "../utils/table.js";
import { loadIndex, outputWidth, UserError } from "./shared.js";

const GROUPS: GroupBy[] = ["day", "project", "model", "session"];

export interface UsageOptions {
	by?: string;
	since?: string;
	until?: string;
	project?: string;
	limit?: string;
	json?: boolean;
	claudeDir?: string;
	verbose?: boolean;
	transcriptsOnly?: boolean;
	/** Internal (cctab ui): `project` is an exact project path, not a substring. */
	projectExact?: boolean;
}

export function registerUsage(program: Command): void {
	program
		.command("usage")
		.description(
			"Show what Claude Code has cost you: today, 7 days, 30 days, all time",
		)
		.option("-b, --by <group>", `break down by ${GROUPS.join(" | ")}`)
		.option(
			"-s, --since <date>",
			"start date: YYYY-MM-DD, YYYYMMDD, today, yesterday, 7d, 2w",
		)
		.option("-u, --until <date>", "end date, inclusive (same formats)")
		.option("-p, --project <name>", "only projects whose path contains <name>")
		.option(
			"-n, --limit <n>",
			"max rows for --by session / project (default 20)",
		)
		.option("--json", "machine-readable output")
		.option(
			"--transcripts-only",
			"leave out background calls that Claude Code reports but doesn't log",
		)
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details and skipped-line counts on stderr")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab usage                         today / 7d / 30d / all time
  $ cctab usage --by day --since 7d     daily breakdown for the last week
  $ cctab usage --by project            which projects cost the most
  $ cctab usage --by model --since 2026-12-01 --until 2026-12-31
  $ cctab usage --by session -n 10      top 10 most expensive sessions
  $ cctab usage --project my-app --json

--by day defaults to the last 30 days; other views default to all time.
--since / --until without --by show a daily breakdown of that range.
Costs are at API list prices, from your local Claude Code logs, and include Claude
Code's background calls (titles, summaries) taken from its own session totals.
On a subscription plan you pay a flat fee: set planMonthlyUSD (see \`cctab config\`)
to compare this month's API-equivalent value with what you pay.`,
		)
		.action(async (opts: UsageOptions) => {
			const out = await runUsage(opts);
			process.stdout.write(`${out}\n`);
		});
}

export async function runUsage(
	opts: UsageOptions,
	now = new Date(),
	width = outputWidth(),
): Promise<string> {
	// A date range without --by means "show me that range": break it down by day.
	const by =
		parseGroup(opts.by) ?? (opts.since || opts.until ? "day" : undefined);
	const limit = opts.limit ? Number.parseInt(opts.limit, 10) : 20;
	if (!Number.isFinite(limit) || limit < 1)
		throw new UserError("--limit must be a positive number.");
	let range: TimeRange;
	try {
		range =
			opts.since || opts.until
				? rangeFromArgs(opts.since, opts.until, now)
				: by === "day"
					? lastDays(30, now)
					: ALL_TIME;
	} catch (err) {
		throw new UserError((err as Error).message);
	}

	const { db } = await loadIndex({
		claudeDir: opts.claudeDir,
		verbose: opts.verbose,
		quiet: opts.json,
	});
	try {
		const background = !opts.transcriptsOnly;
		if (!by) {
			const exact = opts.projectExact === true;
			const periods = periodSummaries(db, opts.project, now, background, exact);
			const plan = planComparison(db, opts.project, now, background, exact);
			return opts.json
				? JSON.stringify(periodsJson(periods, plan), null, 2)
				: renderPeriods(periods, width, plan);
		}
		const titles =
			by === "session"
				? new Map([...sessionMeta(db)].map(([id, m]) => [id, m.title]))
				: undefined;
		const rows = buildRows(
			by,
			aggregate(
				db,
				{
					...range,
					project: opts.project,
					projectExact: opts.projectExact,
					background,
				},
				SQL_GROUP[by],
			),
			titles,
		);
		if (opts.json) return JSON.stringify(groupedJson(by, range, rows), null, 2);
		const shown =
			by === "session" || by === "project" ? rows.slice(0, limit) : rows;
		const total = mergeSummaries(rows.map((r) => r.summary));
		return renderGrouped(by, shown, total, rows.length - shown.length, width);
	} finally {
		db.close();
	}
}

function parseGroup(v?: string): GroupBy | undefined {
	if (v === undefined) return undefined;
	if ((GROUPS as string[]).includes(v)) return v as GroupBy;
	throw new UserError(`--by must be one of: ${GROUPS.join(", ")}`);
}

const PERIODS: [string, number | null][] = [
	["Today", 1],
	["Last 7 days", 7],
	["Last 30 days", 30],
	["All time", null],
];

export type PeriodSummary = [label: string, summary: CostSummary];

export function periodSummaries(
	db: Database,
	project: string | undefined,
	now: Date,
	background = true,
	projectExact = false,
): PeriodSummary[] {
	return PERIODS.map(([label, days]) => {
		const range = days ? lastDays(days, now) : ALL_TIME;
		const [row] = aggregate(db, {
			...range,
			project,
			projectExact,
			background,
		});
		return [label, row ? toSummary(row) : emptySummary()];
	});
}

export interface PlanComparison {
	monthlyUSD: number;
	/** API-equivalent cost since the 1st of this month. */
	monthToDate: number;
}

/** Only when planMonthlyUSD is configured. */
function planComparison(
	db: Database,
	project: string | undefined,
	now: Date,
	background: boolean,
	projectExact = false,
): PlanComparison | null {
	const monthlyUSD = readConfig().planMonthlyUSD;
	if (!monthlyUSD) return null;
	const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
	const [row] = aggregate(db, {
		from,
		to: Number.MAX_SAFE_INTEGER,
		project,
		projectExact,
		background,
	});
	return { monthlyUSD, monthToDate: row?.cost ?? 0 };
}

// ── rendering ──────────────────────────────────────────────────────────────

const tokenColumns: Column[] = [
	{ header: "Cost", align: "right", priority: 0 },
	{ header: "Input", align: "right", priority: 4 },
	{ header: "Output", align: "right", priority: 3 },
	{ header: "Cache write", align: "right", priority: 5 },
	{ header: "Cache read", align: "right", priority: 6 },
	{ header: "Tokens", align: "right", priority: 2 },
];

function costCell(s: CostSummary): string {
	if (s.events > 0 && s.unknownCostEvents === s.events) return "unknown";
	return formatCost(s.cost) + (s.unknownCostEvents > 0 ? "*" : "");
}

function tokenCells(s: CostSummary): string[] {
	const write = s.cacheWrite5mTokens + s.cacheWrite1hTokens;
	const total = s.inputTokens + s.outputTokens + write + s.cacheReadTokens;
	return [
		costCell(s),
		formatTokens(s.inputTokens),
		formatTokens(s.outputTokens),
		formatTokens(write),
		formatTokens(s.cacheReadTokens),
		formatTokens(total),
	];
}

const style = { header: pc.bold, dim: pc.dim, bold: pc.bold };

function footnotes(all: CostSummary, plan?: PlanComparison | null): string {
	const notes: string[] = [];
	if (plan) {
		const x = plan.monthToDate / plan.monthlyUSD;
		notes.push(
			`This month: ${formatCost(plan.monthToDate)} at API prices on your ${formatCost(plan.monthlyUSD)}/month plan (${x >= 10 ? x.toFixed(0) : x.toFixed(1)}× its price).`,
		);
	}
	if (all.unknownCostEvents > 0) {
		const n = all.unknownCostEvents;
		notes.push(
			`* excludes ${n} response${n === 1 ? "" : "s"} from models without a known price (tokens are counted)`,
		);
	}
	if (all.backgroundCost > 0) {
		notes.push(
			`Includes ${formatCost(all.backgroundCost)} of background calls (titles, summaries) from Claude Code's own totals.`,
		);
	}
	notes.push(
		plan
			? "At API list prices from local logs."
			: "At API list prices. On a subscription plan? Set planMonthlyUSD (cctab config).",
	);
	return `\n${notes.map((n) => pc.dim(n)).join("\n")}`;
}

export function renderPeriods(
	periods: PeriodSummary[],
	width = outputWidth(),
	plan?: PlanComparison | null,
): string {
	const allTime = periods.at(-1)?.[1] ?? emptySummary();
	if (allTime.events === 0) return emptyMessage();
	const columns: Column[] = [
		{ header: "Period", priority: 0 },
		...tokenColumns,
	];
	const rows = periods.map(([label, s]) => [label, ...tokenCells(s)]);
	return (
		renderTable(columns, rows, { width, style }) + footnotes(allTime, plan)
	);
}

export function renderGrouped(
	by: GroupBy,
	rows: ReportRow[],
	total: CostSummary,
	hidden: number,
	width = outputWidth(),
): string {
	if (rows.length === 0) return emptyMessage();
	const header = {
		day: "Date",
		project: "Project",
		model: "Model",
		session: "Session",
	}[by];
	const columns: Column[] = [
		{ header, priority: 0, maxWidth: 40 },
		...tokenColumns,
	];
	if (by === "session") {
		columns.push(
			{ header: "Project", priority: 7, maxWidth: 24 },
			{ header: "Last active", priority: 8 },
		);
	}
	const body = rows.map((r) => {
		const cells = [r.label, ...tokenCells(r.summary)];
		if (by === "session") cells.push(r.project ?? "", dayKey(r.lastActive));
		return cells;
	});
	const more =
		hidden > 0 ? `\n${pc.dim(`… ${hidden} more (use --limit or --json)`)}` : "";
	return (
		renderTable(columns, body, {
			total: ["Total", ...tokenCells(total)],
			width,
			style,
		}) +
		more +
		footnotes(total)
	);
}

function emptyMessage(): string {
	return "No Claude Code usage found for this selection.";
}

// ── JSON ───────────────────────────────────────────────────────────────────

function summaryJson(s: CostSummary) {
	return {
		cost:
			s.events > 0 && s.unknownCostEvents === s.events ? null : round(s.cost),
		costComplete: s.unknownCostEvents === 0,
		backgroundCost: round(s.backgroundCost),
		responses: s.events,
		unknownPriceResponses: s.unknownCostEvents,
		tokens: {
			input: s.inputTokens,
			output: s.outputTokens,
			cacheWrite5m: s.cacheWrite5mTokens,
			cacheWrite1h: s.cacheWrite1hTokens,
			cacheRead: s.cacheReadTokens,
		},
	};
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const iso = (ms: number) =>
	ms <= 0 || ms >= Number.MAX_SAFE_INTEGER ? null : new Date(ms).toISOString();

function periodsJson(periods: PeriodSummary[], plan: PlanComparison | null) {
	return {
		currency: "USD",
		...(plan
			? {
					plan: {
						monthlyUSD: plan.monthlyUSD,
						monthToDateCost: round(plan.monthToDate),
					},
				}
			: {}),
		periods: periods.map(([label, s]) => ({
			period: label,
			...summaryJson(s),
		})),
	};
}

function groupedJson(by: GroupBy, range: TimeRange, rows: ReportRow[]) {
	return {
		currency: "USD",
		groupBy: by,
		range: { from: iso(range.from), to: iso(range.to) },
		rows: rows.map((r) => ({
			key: r.key,
			label: r.label,
			...(r.project !== undefined ? { project: r.project } : {}),
			lastActive: new Date(r.lastActive).toISOString(),
			...summaryJson(r.summary),
		})),
		total: summaryJson(mergeSummaries(rows.map((r) => r.summary))),
	};
}
