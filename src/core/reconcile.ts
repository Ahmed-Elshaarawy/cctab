// Closes the gap between transcripts and Claude Code's own totals.
//
// Claude Code makes background API calls (titles, summaries, classifiers, compaction side
// queries) that never reach the transcripts, so transcript-derived cost runs 1–5% low. Its
// cost-state records do include them, per model and per process. For every session that has
// them we add "background" rows to the events table: per model, reported cost minus transcript
// cost (never negative), spread over the session's UTC days in proportion to its transcript
// cost on each day. Every report then includes them with no special cases.
import type { Database } from "../utils/sqlite.js";
import { normalizeModelId } from "./pricing.js";

/** Below this, a difference is rounding: not worth a row. */
const EPSILON = 1e-7;
const DAY_MS = 86_400_000;

/** Model label for old cost-state records that only carry a session total. */
export const UNATTRIBUTED_MODEL = "background";

/** Rebuilds the background rows of the given sessions (all sessions when omitted). Call inside a transaction. */
export function reconcileSessions(
	db: Database,
	sessionIds?: Iterable<string>,
): void {
	const ids =
		sessionIds ??
		(
			db.prepare("SELECT DISTINCT session_id FROM reported").all() as {
				session_id: string;
			}[]
		).map((r) => r.session_id);
	const clear = db.prepare(
		"DELETE FROM events WHERE background = 1 AND session_id = ?",
	);
	const reported = db.prepare(
		"SELECT model, SUM(cost) AS cost FROM reported WHERE session_id = ? GROUP BY model",
	);
	const ours = db.prepare(
		"SELECT model, COALESCE(SUM(cost), 0) AS cost FROM events WHERE session_id = ? AND background = 0 GROUP BY model",
	);
	const days = db.prepare(
		`SELECT ts / ${DAY_MS} AS day, COALESCE(SUM(cost), 0) AS cost, COUNT(*) AS n, MAX(ts) AS last,
			MAX(project) AS project, MAX(project_dir) AS project_dir
		FROM events WHERE session_id = ? AND background = 0 GROUP BY day`,
	);
	const insert = db.prepare(
		`INSERT OR REPLACE INTO events (key, file_id, session_id, ts, model, project, project_dir, git_branch,
			is_sidechain, input, output, cw5m, cw1h, cr, web, fast, cost, background)
		VALUES (?, 0, ?, ?, ?, ?, ?, NULL, 0, 0, 0, 0, 0, 0, 0, 0, ?, 1)`,
	);

	for (const sid of ids) {
		clear.run(sid);
		const rep = reported.all(sid) as { model: string; cost: number }[];
		if (rep.length === 0) continue;
		const dayRows = days.all(sid) as {
			day: number;
			cost: number;
			n: number;
			last: number;
			project: string;
			project_dir: string;
		}[];
		if (dayRows.length === 0) continue; // nothing to attach the cost to (no transcript yet)

		const oursByModel = new Map<string, number>();
		let oursTotal = 0;
		for (const r of ours.all(sid) as { model: string; cost: number }[]) {
			const id = normalizeModelId(r.model);
			oursByModel.set(id, (oursByModel.get(id) ?? 0) + r.cost);
			oursTotal += r.cost;
		}

		const gaps: [string, number][] = [];
		if (rep.some((r) => r.model === "" && r.cost > 0)) {
			// Old records: only the session total is known.
			const total = rep.reduce((a, r) => a + r.cost, 0);
			gaps.push([UNATTRIBUTED_MODEL, total - oursTotal]);
		} else {
			for (const r of rep)
				gaps.push([
					r.model,
					r.cost - (oursByModel.get(normalizeModelId(r.model)) ?? 0),
				]);
		}

		const costSum = dayRows.reduce((a, d) => a + d.cost, 0);
		const countSum = dayRows.reduce((a, d) => a + d.n, 0);
		for (const [model, gap] of gaps) {
			if (gap <= EPSILON) continue;
			for (const d of dayRows) {
				const share = costSum > 0 ? d.cost / costSum : d.n / countSum;
				if (share <= 0) continue;
				insert.run(
					`bg:${sid}:${model}:${d.day}`,
					sid,
					d.last,
					model,
					d.project,
					d.project_dir,
					gap * share,
				);
			}
		}
	}
}
