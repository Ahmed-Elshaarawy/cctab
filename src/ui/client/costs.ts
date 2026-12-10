import { api } from "./api.js";
import { barList, chartCard, columnChart, type TipRow } from "./charts.js";
import { fill, h } from "./dom.js";
import {
	baseName,
	compact,
	money,
	plural,
	shortDate,
	type Tokens,
	totalTokens,
	ymd,
} from "./format.js";
import { showError } from "./widgets.js";

interface Summary {
	cost: number | null;
	costComplete: boolean;
	backgroundCost: number;
	responses: number;
	unknownPriceResponses: number;
	tokens: Tokens;
}
interface Periods {
	periods: (Summary & { period: string })[];
	plan?: { monthlyUSD: number; monthToDateCost: number };
}
interface Row extends Summary {
	key: string;
	label: string;
	project?: string;
	lastActive: string;
}
interface Grouped {
	rows: Row[];
	total: Summary;
}

const state = { days: 30, project: "" };
let projects: Row[] | null = null;

const details = (s: Summary): TipRow[] => [
	[plural(s.responses, "response"), ""],
	[compact(totalTokens(s.tokens)), "tokens"],
	...(s.unknownPriceResponses > 0
		? ([[String(s.unknownPriceResponses), "without a known price"]] as TipRow[])
		: []),
];
const cost = (s: Summary) => s.cost ?? 0;

function tile(label: string, value: string, sub: string): HTMLElement {
	return h(
		"div",
		{ class: "tile" },
		h("div", { class: "tile-label" }, label),
		h("div", { class: "tile-value" }, value),
		h("div", { class: "muted" }, sub),
	);
}

function filters(onChange: () => void): HTMLElement {
	const presets = h(
		"div",
		{ class: "segmented", role: "group", "aria-label": "Date range" },
		...[7, 30, 90].map((d) => {
			const b = h(
				"button",
				{ type: "button", "aria-pressed": String(state.days === d) },
				`${d} days`,
			);
			b.addEventListener("click", () => {
				state.days = d;
				onChange();
			});
			return b;
		}),
	);
	const select = h(
		"select",
		{ "aria-label": "Project" },
		h("option", { value: "" }, "All projects"),
		...(projects ?? []).map((p) => {
			const value = p.key; // the exact project path (the server matches it exactly)
			return h(
				"option",
				{ value, selected: state.project === value },
				baseName(p.label),
			);
		}),
	);
	select.addEventListener("change", () => {
		state.project = select.value;
		onChange();
	});
	return h("div", { class: "filters" }, presets, select);
}

export async function costsView(root: HTMLElement): Promise<void> {
	const render = async () => {
		root.classList.add("loading");
		const since = new Date();
		since.setDate(since.getDate() - (state.days - 1));
		const range = { since: ymd(since), project: state.project || undefined };
		projects ??= (await api<Grouped>("usage", { by: "project" })).rows;
		const [periods, days, models, byProject] = [
			await api<Periods>("usage", { project: range.project }),
			await api<Grouped>("usage", { ...range, by: "day" }),
			await api<Grouped>("usage", { ...range, by: "model" }),
			await api<Grouped>("usage", { ...range, by: "project" }),
		];

		// Every day in the range, including the ones without usage.
		const byKey = new Map(days.rows.map((r) => [r.key, r]));
		const points = [];
		for (let i = 0; i < state.days; i++) {
			const d = new Date(since);
			d.setDate(since.getDate() + i);
			const key = ymd(d);
			const r = byKey.get(key);
			points.push({
				label: shortDate(key),
				tick: shortDate(key),
				value: r ? cost(r) : 0,
				details: r ? details(r) : ([["No usage", ""]] as TipRow[]),
			});
		}
		const t = days.total;
		const incomplete =
			t.unknownPriceResponses > 0
				? ` · ${t.unknownPriceResponses} responses have no known price`
				: "";

		const tiles = h(
			"div",
			{ class: "tiles" },
			...periods.periods.map((p) =>
				tile(p.period, money(p.cost), plural(p.responses, "response")),
			),
			periods.plan
				? tile(
						"This month vs your plan",
						money(periods.plan.monthToDateCost),
						`API value · plan ${money(periods.plan.monthlyUSD)}/month`,
					)
				: null,
		);
		const rowTable = (
			rows: Row[],
			first: string,
			name: (r: Row) => string,
		) => ({
			columns: [
				{ label: first },
				{ label: "Cost", numeric: true },
				{ label: "Responses", numeric: true },
				{ label: "Tokens", numeric: true },
			],
			rows: rows.map((r) => [
				name(r),
				money(r.cost),
				r.responses.toLocaleString("en-US"),
				compact(totalTokens(r.tokens)),
			]),
		});

		fill(
			root,
			filters(() => void render().catch((err) => showError(root, err))),
			tiles,
			chartCard(
				"Cost per day",
				`${money(t.cost)} in the last ${state.days} days · ${plural(t.responses, "response")}${incomplete}`,
				columnChart(points, money, "Cost"),
				rowTable(days.rows, "Day", (r) => r.key),
			),
			h(
				"div",
				{ class: "grid2" },
				chartCard(
					"By model",
					`Last ${state.days} days`,
					barList(
						models.rows.map((r) => ({
							label: r.label,
							value: cost(r),
							details: details(r),
						})),
						money,
						"Cost",
					),
					rowTable(models.rows, "Model", (r) => r.label),
				),
				chartCard(
					"By project",
					`Last ${state.days} days`,
					barList(
						byProject.rows.slice(0, 12).map((r) => ({
							label: baseName(r.label),
							value: cost(r),
							details: [...details(r), [r.project ?? r.key, ""] as TipRow],
						})),
						money,
						"Cost",
					),
					rowTable(byProject.rows, "Project", (r) => r.project ?? r.label),
				),
			),
			h(
				"p",
				{ class: "muted footnote" },
				"API-equivalent cost from your local Claude Code logs, including Claude Code's background calls. Same numbers as cctab usage.",
			),
		);
		root.classList.remove("loading");
	};
	await render();
}
