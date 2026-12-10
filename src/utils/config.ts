// cctab's own config (~/.config/cctab/config.json). Read on the statusline's hot path:
// plain JSON + lenient merge with defaults, no zod. Bad values fall back to defaults.
import fs from "node:fs";
import path from "node:path";
import { configDir } from "../core/paths.js";

export const THEMES = ["minimal", "powerline", "emoji", "mono"] as const;
export type ThemeName = (typeof THEMES)[number];

export const SEGMENTS = [
	"model",
	"sessionCost",
	"todayCost",
	"context",
	"branch",
	"rateLimit",
	"weekLimit",
] as const;
export type SegmentName = (typeof SEGMENTS)[number];

export interface Config {
	/** What your Claude plan costs per month (e.g. 20, 100, 200). Lets `usage` compare API value to it. */
	planMonthlyUSD: number | null;
	statusline: {
		theme: ThemeName;
		segments: Record<SegmentName, boolean>;
		/** Optional daily budget in USD: today's cost turns yellow at 80% and red above it. */
		dailyBudget: number | null;
		/** The statusLine setting cctab replaced on install, restored on uninstall. */
		previousStatusLine?: unknown;
		/** The exact command cctab wrote, so uninstall recognizes it wherever cctab lives. */
		installedCommand?: string;
	};
}

export const DEFAULT_CONFIG: Config = {
	planMonthlyUSD: null,
	statusline: {
		theme: "minimal",
		segments: {
			model: true,
			sessionCost: true,
			todayCost: true,
			context: true,
			branch: true,
			rateLimit: true,
			weekLimit: true,
		},
		dailyBudget: null,
	},
};

export const configPath = (): string => path.join(configDir(), "config.json");

/** Merges a parsed config file over the defaults, ignoring anything invalid. */
export function normalizeConfig(raw: unknown): Config {
	const out = structuredClone(DEFAULT_CONFIG);
	const plan = (raw as { planMonthlyUSD?: unknown } | null)?.planMonthlyUSD;
	if (typeof plan === "number" && plan > 0) out.planMonthlyUSD = plan;
	const sl = (raw as { statusline?: Record<string, unknown> } | null)
		?.statusline;
	if (!sl || typeof sl !== "object") return out;
	if (
		typeof sl.theme === "string" &&
		(THEMES as readonly string[]).includes(sl.theme)
	) {
		out.statusline.theme = sl.theme as ThemeName;
	}
	const segs = sl.segments as Record<string, unknown> | undefined;
	if (segs && typeof segs === "object") {
		for (const name of SEGMENTS)
			if (typeof segs[name] === "boolean")
				out.statusline.segments[name] = segs[name];
	}
	if (typeof sl.dailyBudget === "number" && sl.dailyBudget > 0)
		out.statusline.dailyBudget = sl.dailyBudget;
	if ("previousStatusLine" in sl)
		out.statusline.previousStatusLine = sl.previousStatusLine;
	if (typeof sl.installedCommand === "string")
		out.statusline.installedCommand = sl.installedCommand;
	return out;
}

/** Reads the config; never throws. Missing or broken files give the defaults. */
export function readConfig(file = configPath()): Config {
	try {
		return normalizeConfig(JSON.parse(fs.readFileSync(file, "utf8")));
	} catch {
		return structuredClone(DEFAULT_CONFIG);
	}
}

/** Creates the config file with defaults if it doesn't exist yet. Returns true if created. */
export function ensureConfig(file = configPath()): boolean {
	if (fs.existsSync(file)) return false;
	writeConfig(DEFAULT_CONFIG, file);
	return true;
}

export function writeConfig(config: Config, file = configPath()): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`);
	fs.renameSync(tmp, file);
}
