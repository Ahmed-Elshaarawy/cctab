// Helpers shared by the sessions subcommands.
import { SessionLookupError, type SessionSummary } from "../core/sessions.js";
import { localDateTime } from "../utils/dates.js";
import { baseName, formatCost } from "../utils/format.js";
import type { Database } from "../utils/sqlite.js";
import { loadIndex, UserError } from "./shared.js";

/** Options every sessions subcommand accepts. */
export interface IndexArgs {
	claudeDir?: string;
	verbose?: boolean;
}

export const shortId = (id: string) => id.slice(0, 8);

/** Opens the up-to-date index, runs fn, closes it. Lookup errors become friendly messages. */
export async function withIndex<T>(
	opts: IndexArgs & { json?: boolean },
	fn: (db: Database) => T | Promise<T>,
): Promise<T> {
	const { db } = await loadIndex({
		claudeDir: opts.claudeDir,
		verbose: opts.verbose,
		quiet: opts.json,
	});
	try {
		return await fn(db);
	} catch (err) {
		if (err instanceof SessionLookupError) {
			const list = err.candidates.map(
				(s) =>
					`  ${shortId(s.id)}  ${localDateTime(s.lastActive)}  ${s.title ?? baseName(s.project)}`,
			);
			throw new UserError([err.message, ...list].join("\n"));
		}
		throw err;
	} finally {
		db.close();
	}
}

export function sessionJson(s: SessionSummary) {
	return {
		id: s.id,
		title: s.title,
		project: s.project,
		branch: s.branch,
		firstActive: new Date(s.firstActive).toISOString(),
		lastActive: new Date(s.lastActive).toISOString(),
		prompts: s.prompts,
		responses: s.responses,
		subagents: s.subagents,
		cost:
			s.responses > 0 && s.unknownCostEvents === s.responses
				? null
				: Math.round(s.cost * 1e6) / 1e6,
		costComplete: s.unknownCostEvents === 0,
		backgroundCost: Math.round(s.backgroundCost * 1e6) / 1e6,
	};
}

export const sessionCost = (s: SessionSummary): string =>
	s.responses > 0 && s.unknownCostEvents === s.responses
		? "unknown"
		: formatCost(s.cost) + (s.unknownCostEvents > 0 ? "*" : "");
