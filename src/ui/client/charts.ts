// Charts in plain SVG/HTML, following the dataviz mark specs: bars <= 24px with a 4px rounded
// data end and a square baseline, hairline grid, hover AND focus tooltips on hit targets larger
// than the mark, and a table view for every chart so no value is hover-only.
import { type Child, fill, h, s } from "./dom.js";
import { niceTicks } from "./scale.js";

// ── tooltip ────────────────────────────────────────────────────────────────

let tip: HTMLDivElement | null = null;

/** Rows of [value, label]: the value leads (strong), the label follows. */
export type TipRow = [value: string, label: string];

export function showTip(anchor: Element, title: string, rows: TipRow[]): void {
	if (!tip) {
		tip = h("div", { class: "tooltip", role: "tooltip" });
		document.body.append(tip);
	}
	fill(
		tip,
		h("div", { class: "tip-title" }, title),
		...rows.map(([v, l]) =>
			h("div", { class: "tip-row" }, h("strong", {}, v), h("span", {}, l)),
		),
	);
	tip.hidden = false;
	const r = anchor.getBoundingClientRect();
	const t = tip.getBoundingClientRect();
	const left = Math.min(
		Math.max(8, r.left + r.width / 2 - t.width / 2),
		innerWidth - t.width - 8,
	);
	const above = r.top - t.height - 8;
	tip.style.left = `${left + scrollX}px`;
	tip.style.top = `${(above > 8 ? above : r.bottom + 8) + scrollY}px`;
}

export function hideTip(): void {
	if (tip) tip.hidden = true;
}

function hoverable(el: Element, title: string, rows: () => TipRow[]): void {
	const show = () => showTip(el, title, rows());
	el.addEventListener("pointerenter", show);
	el.addEventListener("focus", show);
	el.addEventListener("pointerleave", hideTip);
	el.addEventListener("blur", hideTip);
}

// ── column chart (one series over time) ────────────────────────────────────

export interface Point {
	label: string;
	/** Short axis label. */
	tick: string;
	value: number;
	details: TipRow[];
}

/** One-series column chart. Re-renders on resize to stay crisp at any width. */
export function columnChart(
	points: Point[],
	format: (n: number) => string,
	name: string,
): HTMLElement {
	const box = h("div", { class: "chart" });
	const draw = () => {
		const width = Math.max(280, box.clientWidth);
		const height = 220;
		const m = { top: 12, right: 8, bottom: 26, left: 56 };
		const plotW = width - m.left - m.right;
		const plotH = height - m.top - m.bottom;
		const max = Math.max(0, ...points.map((p) => p.value));
		const ticks = niceTicks(max);
		const top = ticks[ticks.length - 1] ?? 1;
		const y = (v: number) => m.top + plotH - (v / top) * plotH;
		const band = plotW / Math.max(1, points.length);
		const barW = Math.max(2, Math.min(24, band * 0.7));
		// Every nth tick label so they never collide (~64px each).
		const every = Math.max(1, Math.ceil(64 / band));

		const svg = s("svg", {
			width,
			height,
			viewBox: `0 0 ${width} ${height}`,
			role: "img",
			"aria-label": name,
		});
		for (const t of ticks) {
			svg.append(
				s("line", {
					class: "grid",
					x1: m.left,
					x2: width - m.right,
					y1: y(t),
					y2: y(t),
				}),
				s(
					"text",
					{ class: "axis", x: m.left - 8, y: y(t) + 4, "text-anchor": "end" },
					format(t),
				),
			);
		}
		svg.append(
			s("line", {
				class: "baseline",
				x1: m.left,
				x2: width - m.right,
				y1: y(0),
				y2: y(0),
			}),
		);
		points.forEach((p, i) => {
			const cx = m.left + band * i + band / 2;
			const x = cx - barW / 2;
			const h0 = y(0) - y(p.value);
			if (p.value > 0) {
				// 4px rounded data end, square at the baseline.
				const r = Math.min(4, barW / 2, h0);
				svg.append(
					s("path", {
						class: "bar",
						d: `M${x},${y(0)} V${y(p.value) + r} Q${x},${y(p.value)} ${x + r},${y(p.value)} H${x + barW - r} Q${x + barW},${y(p.value)} ${x + barW},${y(p.value) + r} V${y(0)} Z`,
					}),
				);
			}
			// The hit target is the whole band, full height: bigger than the mark.
			const hit = s("rect", {
				class: "hit",
				x: m.left + band * i,
				y: m.top,
				width: band,
				height: plotH,
				tabindex: 0,
				"aria-label": `${p.label}: ${format(p.value)}`,
			});
			hoverable(hit, p.label, () => [[format(p.value), name], ...p.details]);
			svg.append(hit);
			if (i % every === 0)
				svg.append(
					s(
						"text",
						{ class: "axis", x: cx, y: height - 8, "text-anchor": "middle" },
						p.tick,
					),
				);
		});
		fill(box, svg);
	};
	new ResizeObserver(() => draw()).observe(box);
	return box;
}

// ── bar list (one series by category) ──────────────────────────────────────

export interface BarRow {
	label: string;
	sub?: string;
	value: number;
	details: TipRow[];
}

/** CSP forbids style attributes; the CSSOM is allowed. */
function barFill(percent: number): HTMLDivElement {
	const el = h("div", { class: "barfill" });
	el.style.width = `${percent}%`;
	return el;
}

/** Horizontal bars with the value at the tip: easiest form for long category names. */
export function barList(
	rows: BarRow[],
	format: (n: number) => string,
	name: string,
): HTMLElement {
	const max = Math.max(0, ...rows.map((r) => r.value));
	return h(
		"div",
		{ class: "barlist", role: "list", "aria-label": name },
		...rows.map((r) => {
			const row = h(
				"div",
				{
					class: "barrow",
					role: "listitem",
					tabindex: 0,
					"aria-label": `${r.label}: ${format(r.value)}`,
				},
				h(
					"div",
					{ class: "barlabel" },
					h("span", {}, r.label),
					r.sub ? h("span", { class: "muted" }, r.sub) : null,
				),
				h(
					"div",
					{ class: "bartrack" },
					barFill(max > 0 ? Math.max(0.5, (r.value / max) * 100) : 0),
				),
				h("span", { class: "barvalue" }, format(r.value)),
			);
			hoverable(row, r.label, () => [[format(r.value), name], ...r.details]);
			return row;
		}),
	);
}

// ── card with a table view ─────────────────────────────────────────────────

export interface Table {
	columns: { label: string; numeric?: boolean }[];
	rows: Child[][];
}

export function table(t: Table): HTMLTableElement {
	return h(
		"table",
		{},
		h(
			"thead",
			{},
			h(
				"tr",
				{},
				...t.columns.map((c) =>
					h("th", { class: c.numeric ? "num" : "" }, c.label),
				),
			),
		),
		h(
			"tbody",
			{},
			...t.rows.map((r) =>
				h(
					"tr",
					{},
					...r.map((cell, i) =>
						h("td", { class: t.columns[i]?.numeric ? "num" : "" }, cell),
					),
				),
			),
		),
	);
}

/** A titled card that switches between the chart and the same data as a table. */
export function chartCard(
	title: string,
	subtitle: Child,
	chart: HTMLElement,
	data: Table,
): HTMLElement {
	const body = h("div", { class: "card-body" }, chart);
	let asTable = false;
	const toggle = h(
		"button",
		{ class: "ghost", type: "button", "aria-pressed": "false" },
		"Table",
	);
	toggle.addEventListener("click", () => {
		asTable = !asTable;
		toggle.setAttribute("aria-pressed", String(asTable));
		toggle.textContent = asTable ? "Chart" : "Table";
		fill(
			body,
			asTable ? h("div", { class: "table-wrap" }, table(data)) : chart,
		);
	});
	return h(
		"section",
		{ class: "card" },
		h(
			"header",
			{ class: "card-head" },
			h("div", {}, h("h2", {}, title), h("p", { class: "muted" }, subtitle)),
			toggle,
		),
		body,
	);
}
