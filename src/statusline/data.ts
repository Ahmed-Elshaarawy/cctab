import fs from "node:fs";
import path from "node:path";
import { addDays, startOfDay } from "../utils/dates.js";
import type { Database } from "../utils/sqlite.js";

/** What Claude Code sends on stdin (see docs/log-format.md §7). Every field may be absent. */
export interface StatusInput {
	session_id?: string;
	transcript_path?: string;
	cwd?: string;
	model?: { id?: string; display_name?: string };
	workspace?: { current_dir?: string; project_dir?: string };
	cost?: { total_cost_usd?: number; total_duration_ms?: number };
	context_window?: {
		context_window_size?: number;
		used_percentage?: number | null;
		current_usage?: {
			input_tokens?: number;
			cache_creation_input_tokens?: number;
			cache_read_input_tokens?: number;
		} | null;
	};
	rate_limits?: {
		five_hour?: { used_percentage?: number; resets_at?: number };
		seven_day?: { used_percentage?: number; resets_at?: number };
	};
	worktree?: { branch?: string };
}

/** Everything a theme can show. null = unknown / not available (segment is hidden). */
export interface StatusData {
	model: string | null;
	sessionCost: number | null;
	/** Today's total across all sessions, from the index. "pending" while the first index builds. */
	todayCost: number | null | "pending";
	contextPct: number | null;
	branch: string | null;
	/** 5-hour rate-limit window usage. Shown whenever Claude Code sends it (subscription plans); no plan check here. */
	rateLimitPct: number | null;
	/** 7-day rate-limit window usage. Shown whenever Claude Code sends it (subscription plans); no plan check here. */
	weekLimitPct: number | null;
}

export function parseInput(raw: string): StatusInput {
	try {
		const v = JSON.parse(raw);
		return v && typeof v === "object" ? (v as StatusInput) : {};
	} catch {
		return {};
	}
}

const num = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;

export function modelName(input: StatusInput): string | null {
	return input.model?.display_name || input.model?.id || null;
}

export function contextPercent(input: StatusInput): number | null {
	const cw = input.context_window;
	if (!cw) return null;
	const pct = num(cw.used_percentage);
	if (pct !== null) return pct;
	const size = num(cw.context_window_size);
	const u = cw.current_usage;
	if (!size || !u) return null;
	const used =
		(u.input_tokens ?? 0) +
		(u.cache_creation_input_tokens ?? 0) +
		(u.cache_read_input_tokens ?? 0);
	return (used / size) * 100;
}

/**
 * Current git branch by reading .git/HEAD directly (spawning `git` costs tens of ms on Windows).
 * Handles worktrees and submodules, where .git is a file pointing at the real git dir.
 */
export function gitBranch(startDir: string | undefined): string | null {
	if (!startDir) return null;
	let dir = path.resolve(startDir);
	for (let i = 0; i < 40; i++) {
		const dotGit = path.join(dir, ".git");
		let st: fs.Stats | undefined;
		try {
			st = fs.statSync(dotGit);
		} catch {
			// no .git here: go up
		}
		if (st) {
			// The nearest .git decides: if it can't be read, don't guess from a parent repo.
			try {
				let gitDir = dotGit;
				if (st.isFile()) {
					const m = /^gitdir:\s*(.+)\s*$/m.exec(
						fs.readFileSync(dotGit, "utf8"),
					);
					if (!m?.[1]) return null;
					gitDir = path.resolve(dir, m[1].trim());
				}
				const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
				const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
				if (ref?.[1]) return ref[1];
				return /^[0-9a-f]{7,}$/i.test(head) ? head.slice(0, 7) : null;
			} catch {
				return null;
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
	return null;
}

/** Sum of known costs since local midnight, straight from the covering index. */
export function todayCost(db: Database, now = new Date()): number {
	const row = db
		.prepare(
			"SELECT COALESCE(SUM(cost), 0) AS cost FROM events WHERE ts >= ? AND ts < ?",
		)
		.get(startOfDay(now).getTime(), addDays(startOfDay(now), 1).getTime()) as {
		cost: number;
	};
	return row.cost;
}

/**
 * The current session's spend that the index hasn't caught up with yet, so "today" is live.
 * Claude Code's stdin total covers this process only (it restarts at 0 on /resume), so it is
 * compared with what the index holds for the session since the process started.
 */
export function unindexedSessionCost(
	db: Database,
	input: StatusInput,
	now = new Date(),
): number {
	const total = num(input.cost?.total_cost_usd);
	if (!input.session_id || total === null || total <= 0) return 0;
	const duration = num(input.cost?.total_duration_ms);
	const since = duration !== null ? now.getTime() - duration : 0;
	const row = db
		.prepare(
			"SELECT COALESCE(SUM(cost), 0) AS cost FROM events WHERE session_id = ? AND ts >= ?",
		)
		.get(input.session_id, since) as { cost: number };
	return Math.max(0, total - row.cost);
}

export function gather(
	input: StatusInput,
	db: Database | null,
	now = new Date(),
): StatusData {
	let today: StatusData["todayCost"] = "pending";
	if (db) {
		try {
			today = todayCost(db, now) + unindexedSessionCost(db, input, now);
		} catch {
			today = null;
		}
	}
	return {
		model: modelName(input),
		sessionCost: num(input.cost?.total_cost_usd),
		todayCost: today,
		contextPct: contextPercent(input),
		branch:
			input.worktree?.branch ||
			gitBranch(input.workspace?.current_dir || input.cwd),
		rateLimitPct: num(input.rate_limits?.five_hour?.used_percentage),
		weekLimitPct: num(input.rate_limits?.seven_day?.used_percentage),
	};
}
