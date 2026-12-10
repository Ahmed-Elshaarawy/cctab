export function money(n: number | null): string {
	if (n === null) return "unknown";
	if (n > 0 && n < 0.01) return "<$0.01";
	return n.toLocaleString("en-US", {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	});
}

/** 1,284 · 12.9K · 4.2M */
export function compact(n: number): string {
	if (Math.abs(n) < 10_000) return Math.round(n).toLocaleString("en-US");
	return new Intl.NumberFormat("en-US", {
		notation: "compact",
		maximumFractionDigits: 1,
	}).format(n);
}

export const plural = (n: number, word: string) =>
	`${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

const pad = (n: number) => String(n).padStart(2, "0");
/** Local YYYY-MM-DD. */
export const ymd = (d: Date) =>
	`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function dateTime(iso: string | null): string {
	if (!iso) return "—";
	const d = new Date(iso);
	return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function shortDate(key: string): string {
	const [y, m, d] = key.split("-").map(Number);
	return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
	});
}

/** The last path segment of a folder (works for / and \ paths). */
export const baseName = (p: string) =>
	p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export interface Tokens {
	input: number;
	output: number;
	cacheWrite5m: number;
	cacheWrite1h: number;
	cacheRead: number;
}
export const totalTokens = (t: Tokens) =>
	t.input + t.output + t.cacheWrite5m + t.cacheWrite1h + t.cacheRead;
