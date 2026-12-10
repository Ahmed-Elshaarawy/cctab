import { truncate, visibleWidth } from "./format.js";

export interface Column {
	header: string;
	align?: "left" | "right";
	/** Lower numbers survive longer on narrow terminals. 0 = never dropped. */
	priority: number;
	/** Max width for left-aligned text columns (they get truncated with …). */
	maxWidth?: number;
}

export interface TableStyle {
	header: (s: string) => string;
	dim: (s: string) => string;
	bold: (s: string) => string;
}

const plain: TableStyle = { header: (s) => s, dim: (s) => s, bold: (s) => s };

/**
 * Renders an aligned table. Columns are dropped (highest priority number first)
 * until it fits `width`. Pass width = Infinity for non-TTY output.
 */
export function renderTable(
	columns: Column[],
	rows: string[][],
	opts: { total?: string[]; width?: number; style?: TableStyle } = {},
): string {
	const style = opts.style ?? plain;
	const width = opts.width ?? Number.POSITIVE_INFINITY;
	const gap = 2;
	let keep = columns.map((_, i) => i);

	const measure = (idx: number[]) => {
		const widths = idx.map((c) => {
			const col = columns[c] as Column;
			const cells = [
				col.header,
				...rows.map((r) => r[c] ?? ""),
				...(opts.total ? [opts.total[c] ?? ""] : []),
			];
			const w = Math.max(...cells.map(visibleWidth));
			return col.maxWidth ? Math.min(w, col.maxWidth) : w;
		});
		return {
			widths,
			total: widths.reduce((a, b) => a + b, 0) + gap * (idx.length - 1),
		};
	};

	let m = measure(keep);
	while (m.total > width && keep.length > 1) {
		const droppable = keep.filter((c) => (columns[c] as Column).priority > 0);
		if (droppable.length === 0) break;
		const worst = droppable.reduce((a, b) =>
			(columns[b] as Column).priority > (columns[a] as Column).priority ? b : a,
		);
		keep = keep.filter((c) => c !== worst);
		m = measure(keep);
	}

	const fmtRow = (cells: string[], wrap: (s: string) => string = (s) => s) =>
		keep
			.map((c, i) => {
				const col = columns[c] as Column;
				const w = m.widths[i] as number;
				const raw = truncate(cells[c] ?? "", w);
				const pad = " ".repeat(Math.max(0, w - visibleWidth(raw)));
				return col.align === "right" ? pad + wrap(raw) : wrap(raw) + pad;
			})
			.join(" ".repeat(gap))
			.trimEnd();

	const lines = [
		fmtRow(
			columns.map((c) => c.header),
			style.header,
		),
	];
	const rule = style.dim(
		"─".repeat(Math.min(m.total, Number.isFinite(width) ? width : m.total)),
	);
	lines.push(rule);
	for (const r of rows) lines.push(fmtRow(r));
	if (opts.total) {
		lines.push(rule);
		lines.push(fmtRow(opts.total, style.bold));
	}
	return lines.join("\n");
}
