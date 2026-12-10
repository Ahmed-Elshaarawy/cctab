import type { SegmentName, ThemeName } from "../utils/config.js";
import { formatCost, visibleWidth } from "../utils/format.js";
import type { StatusData } from "./data.js";

export type Tone = "normal" | "good" | "warn" | "bad";

export interface Segment {
	name: SegmentName;
	/** Short text label used by text themes ("today", "ctx"). */
	label: string;
	value: string;
	emoji: string;
	tone: Tone;
}

export interface RenderOptions {
	theme: ThemeName;
	segments: Record<SegmentName, boolean>;
	color: boolean;
	/** Max visible width; segments are dropped (least important first) to fit. */
	width?: number;
	dailyBudget?: number | null;
}

// Display order, and the order in which segments are dropped when space runs out.
const ORDER: SegmentName[] = [
	"model",
	"context",
	"sessionCost",
	"todayCost",
	"rateLimit",
	"weekLimit",
	"branch",
];
const DROP_ORDER: SegmentName[] = [
	"branch",
	"weekLimit",
	"rateLimit",
	"model",
	"context",
	"todayCost",
	"sessionCost",
];

const pctTone = (p: number): Tone =>
	p >= 80 ? "bad" : p >= 50 ? "warn" : "good";

export function buildSegments(
	d: StatusData,
	opts: Pick<RenderOptions, "segments" | "dailyBudget">,
): Segment[] {
	const out: Segment[] = [];
	const on = (n: SegmentName) => opts.segments[n];
	for (const name of ORDER) {
		if (!on(name)) continue;
		switch (name) {
			case "model":
				if (d.model)
					out.push({
						name,
						label: "",
						value: d.model,
						emoji: "🤖",
						tone: "normal",
					});
				break;
			case "context":
				if (d.contextPct !== null)
					out.push({
						name,
						label: "ctx",
						value: `${Math.round(d.contextPct)}%`,
						emoji: "🧠",
						tone: pctTone(d.contextPct),
					});
				break;
			case "sessionCost":
				if (d.sessionCost !== null)
					out.push({
						name,
						label: "session",
						value: formatCost(d.sessionCost),
						emoji: "💸",
						tone: "normal",
					});
				break;
			case "todayCost": {
				if (d.todayCost === null) break;
				if (d.todayCost === "pending") {
					out.push({
						name,
						label: "today",
						value: "…",
						emoji: "📅",
						tone: "normal",
					});
					break;
				}
				const budget = opts.dailyBudget;
				const tone: Tone = budget
					? d.todayCost > budget
						? "bad"
						: d.todayCost >= budget * 0.8
							? "warn"
							: "good"
					: "normal";
				out.push({
					name,
					label: "today",
					value: formatCost(d.todayCost),
					emoji: "📅",
					tone,
				});
				break;
			}
			case "rateLimit":
				if (d.rateLimitPct !== null)
					out.push({
						name,
						label: "5h",
						value: `${Math.round(d.rateLimitPct)}%`,
						emoji: "⏳",
						tone: pctTone(d.rateLimitPct),
					});
				break;
			case "weekLimit":
				if (d.weekLimitPct !== null)
					out.push({
						name,
						label: "7d",
						value: `${Math.round(d.weekLimitPct)}%`,
						emoji: "📆",
						tone: pctTone(d.weekLimitPct),
					});
				break;
			case "branch":
				if (d.branch)
					out.push({
						name,
						label: "",
						value: d.branch,
						emoji: "🌿",
						tone: "normal",
					});
				break;
		}
	}
	return out;
}

// ── ANSI ───────────────────────────────────────────────────────────────────

const esc = (code: string) => `\u001b[${code}m`;
const RESET = esc("0");

interface Paint {
	fg: (n: number, s: string) => string;
	bold: (s: string) => string;
	dim: (s: string) => string;
}

const painter = (color: boolean): Paint =>
	color
		? {
				fg: (n, s) => `${esc(`38;5;${n}`)}${s}${RESET}`,
				bold: (s) => `${esc("1")}${s}${RESET}`,
				dim: (s) => `${esc("2")}${s}${RESET}`,
			}
		: { fg: (_n, s) => s, bold: (s) => s, dim: (s) => s };

// 256-color palette: readable on dark and light backgrounds.
const TONE_FG: Record<Tone, number> = {
	normal: 252,
	good: 114,
	warn: 179,
	bad: 203,
};
const NAME_FG: Partial<Record<SegmentName, number>> = {
	model: 110,
	branch: 176,
	sessionCost: 150,
};

// ── themes ─────────────────────────────────────────────────────────────────

function minimal(segs: Segment[], p: Paint): string {
	return segs
		.map((s) => {
			const value =
				s.tone === "normal"
					? p.fg(NAME_FG[s.name] ?? TONE_FG.normal, s.value)
					: p.fg(TONE_FG[s.tone], s.value);
			if (s.name === "model") return p.bold(value);
			if (!s.label) return value;
			return s.name === "context" ||
				s.name === "rateLimit" ||
				s.name === "weekLimit"
				? `${p.dim(s.label)} ${value}`
				: `${value} ${p.dim(s.label)}`;
		})
		.join(p.dim(" · "));
}

function emoji(segs: Segment[], p: Paint): string {
	return segs
		.map((s) => {
			const value =
				s.tone === "normal" ? s.value : p.fg(TONE_FG[s.tone], s.value);
			const label =
				s.name === "sessionCost" || s.name === "todayCost"
					? ` ${p.dim(s.label)}`
					: "";
			return `${s.emoji} ${value}${label}`;
		})
		.join("  ");
}

function mono(segs: Segment[]): string {
	return segs
		.map((s) => (s.label ? `${s.label} ${s.value}` : s.value))
		.join(" | ");
}

// Powerline needs a Nerd Font / Powerline-patched font for the arrow glyph.
const PL_ARROW = "";
const PL_BG: Record<SegmentName, number> = {
	model: 24,
	context: 238,
	sessionCost: 29,
	todayCost: 22,
	rateLimit: 238,
	weekLimit: 236,
	branch: 54,
};
const PL_TONE_BG: Record<Tone, number | null> = {
	normal: null,
	good: null,
	warn: 136,
	bad: 124,
};

function powerline(segs: Segment[], color: boolean): string {
	if (!color) return mono(segs);
	let out = "";
	segs.forEach((s, i) => {
		const bg = PL_TONE_BG[s.tone] ?? PL_BG[s.name];
		const text =
			s.label && s.name !== "model" && s.name !== "branch"
				? `${s.label} ${s.value}`
				: s.value;
		const prefix = s.name === "branch" ? " " : "";
		out += `${esc(`48;5;${bg}`)}${esc("38;5;255")} ${prefix}${text} `;
		const next = segs[i + 1];
		const nextBg = next ? (PL_TONE_BG[next.tone] ?? PL_BG[next.name]) : null;
		out +=
			nextBg === null
				? `${RESET}${esc(`38;5;${bg}`)}${PL_ARROW}${RESET}`
				: `${esc(`48;5;${nextBg}`)}${esc(`38;5;${bg}`)}${PL_ARROW}`;
	});
	return out;
}

function renderSegments(
	segs: Segment[],
	theme: ThemeName,
	color: boolean,
): string {
	switch (theme) {
		case "mono":
			return mono(segs);
		case "emoji":
			return emoji(segs, painter(color));
		case "powerline":
			return powerline(segs, color);
		default:
			return minimal(segs, painter(color));
	}
}

/** One statusline row. Drops the least important segments until it fits `width`. */
export function renderStatusline(d: StatusData, opts: RenderOptions): string {
	let segs = buildSegments(d, opts);
	let line = renderSegments(segs, opts.theme, opts.color);
	if (opts.width && opts.width > 0) {
		for (const drop of DROP_ORDER) {
			if (visibleWidth(line) <= opts.width || segs.length <= 1) break;
			if (!segs.some((s) => s.name === drop)) continue;
			segs = segs.filter((s) => s.name !== drop);
			line = renderSegments(segs, opts.theme, opts.color);
		}
	}
	return line;
}
