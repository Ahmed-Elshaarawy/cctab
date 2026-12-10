/** "$1,234.56", "$0.42", "<$0.01", "$0.00". */
export function formatCost(usd: number): string {
	if (usd > 0 && usd < 0.005) return "<$0.01";
	// Manual grouping: toLocaleString loads ICU on first use (~20 ms), too slow for the statusline.
	const [int = "0", frac = "00"] = usd.toFixed(2).split(".");
	const sign = int.startsWith("-") ? "-" : "";
	const digits = sign ? int.slice(1) : int;
	return `${sign}$${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

/** Compact token counts: 950, 12.3K, 4.56M, 1.2B. */
export function formatTokens(n: number): string {
	const abs = Math.abs(n);
	if (abs < 1000) return String(n);
	const units: [number, string][] = [
		[1e9, "B"],
		[1e6, "M"],
		[1e3, "K"],
	];
	for (const [size, unit] of units) {
		if (abs >= size) {
			const v = n / size;
			const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
			return `${Number(v.toFixed(digits))}${unit}`;
		}
	}
	return String(n);
}

/** Last path segment for either separator: "/home/dev/app" and "C:\\src\\app" both give "app". */
export function baseName(p: string): string {
	const parts = p.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? p;
}

/** Visible width of a string: strips ANSI escapes, counts wide chars (emoji, CJK) as 2. */
export function visibleWidth(s: string): number {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI escape sequences
	const plain = s.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x07]*\x07/g, "");
	let w = 0;
	for (const ch of plain) {
		const cp = ch.codePointAt(0) ?? 0;
		if (cp === 0xfe0f || (cp >= 0x300 && cp <= 0x36f)) continue; // variation selector / combining marks
		w +=
			cp >= 0x1100 &&
			(cp <= 0x115f ||
				(cp >= 0x2e80 && cp <= 0xa4cf) ||
				(cp >= 0xac00 && cp <= 0xd7a3) ||
				(cp >= 0xf900 && cp <= 0xfaff) ||
				(cp >= 0xfe30 && cp <= 0xfe4f) ||
				(cp >= 0xff00 && cp <= 0xff60) ||
				(cp >= 0xffe0 && cp <= 0xffe6) ||
				cp >= 0x1f300)
				? 2
				: 1;
	}
	return w;
}

export function truncate(s: string, max: number): string {
	if (visibleWidth(s) <= max) return s;
	let out = "";
	for (const ch of s) {
		if (visibleWidth(`${out}${ch}…`) > max) break;
		out += ch;
	}
	return `${out}…`;
}

/** "45 s", "23 min", "2 h 5 min", "3 d 4 h". */
export function formatDuration(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s} s`;
	const m = Math.round(s / 60);
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
	const d = Math.floor(h / 24);
	return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/**
 * Removes control characters except tab and newline: transcript text must never send escape
 * sequences to a terminal, and they can't be searched for anyway.
 */
export const stripControl = (t: string): string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
	t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
