import fs from "node:fs";
import type { Command } from "commander";
import { discoverLogFiles } from "../core/discover.js";
import { resolveClaudeDir } from "../core/paths.js";
import {
	MARK_END,
	MARK_START,
	NoFullTextSearchError,
	openSearchDb,
	type SearchHit,
	searchDbPath,
	searchMessages,
	toFtsQuery,
	updateSearchIndex,
} from "../core/search.js";
import { listSessions, type SessionSummary } from "../core/sessions.js";
import { cErr, c as pc } from "../utils/colors.js";
import { localDateTime, rangeFromArgs } from "../utils/dates.js";
import { baseName } from "../utils/format.js";
import {
	type IndexArgs,
	sessionJson,
	shortId,
	withIndex,
} from "./sessions-shared.js";
import { outputWidth, UserError } from "./shared.js";

export interface SearchOptions extends IndexArgs {
	since?: string;
	until?: string;
	project?: string;
	limit?: string;
	json?: boolean;
	clear?: boolean;
	/** JSON only, for cctab ui: keep the \u0001 … \u0002 match markers instead of "**". */
	rawMarks?: boolean;
}

const PER_SESSION = 3;
/** Messages fetched per search (best first); sessions beyond them are not listed. */
const HIT_CAP = 1000;

export function registerSessionsSearch(sessions: Command): void {
	sessions
		.command("search [query...]")
		.description("Find sessions by what you or Claude said")
		.option(
			"-s, --since <date>",
			"messages on or after: YYYY-MM-DD, today, yesterday, 7d, 2w",
		)
		.option("-u, --until <date>", "messages on or before (same formats)")
		.option("-p, --project <name>", "only projects whose path contains <name>")
		.option("-n, --limit <n>", "how many sessions to show (default 10)")
		.option("--json", "machine-readable output")
		.option("--clear", "delete the search index")
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details on stderr")
		.addHelpText(
			"after",
			`
Every word must appear; the last may be the start of a word. Accents and case
are ignored. Put a phrase in quotes to match it exactly.

The first search builds a local search index of your prompts and Claude's
replies (never thinking, tool calls, or tool output). It stays on this machine,
drops transcripts Claude Code deletes, and \`cctab sessions search --clear\`
removes it.

Examples:
  $ cctab sessions search flaky login test
  $ cctab sessions search '"rate limit"' --since 30d
  $ cctab sessions search migration -p api --json`,
		)
		.action(async (words: string[], opts: SearchOptions) => {
			process.stdout.write(
				`${await runSessionsSearch(words.join(" "), opts)}\n`,
			);
		});
}

/** Deletes the search index of a Claude folder. Returns the paths removed. */
export function clearSearchIndex(claudeDir: string): string[] {
	const base = searchDbPath(claudeDir);
	const removed: string[] = [];
	for (const p of [base, `${base}-wal`, `${base}-shm`]) {
		if (fs.existsSync(p)) {
			fs.rmSync(p);
			removed.push(p);
		}
	}
	return removed;
}

export async function runSessionsSearch(
	query: string,
	opts: SearchOptions,
	now = new Date(),
	width = outputWidth(),
): Promise<string> {
	const claudeDir = resolveClaudeDir(opts.claudeDir);
	if (opts.clear) {
		const removed = clearSearchIndex(claudeDir);
		return removed.length > 0
			? `Deleted the search index (${removed[0]}).`
			: "There is no search index to delete.";
	}
	if (!toFtsQuery(query))
		throw new UserError(
			"Give some words to search for, e.g. cctab sessions search login bug",
		);
	const limit = opts.limit ? Number.parseInt(opts.limit, 10) : 10;
	if (!Number.isFinite(limit) || limit < 1)
		throw new UserError("--limit must be a positive number.");
	let range = { from: 0, to: Number.MAX_SAFE_INTEGER };
	if (opts.since || opts.until) {
		try {
			range = rangeFromArgs(opts.since, opts.until, now);
		} catch (err) {
			throw new UserError((err as Error).message);
		}
	}

	return withIndex(opts, async (db) => {
		const dbPath = searchDbPath(claudeDir);
		const firstRun = !fs.existsSync(dbPath);
		let sdb: ReturnType<typeof openSearchDb>;
		try {
			sdb = openSearchDb(dbPath);
		} catch (err) {
			if (err instanceof NoFullTextSearchError)
				throw new UserError(err.message);
			throw err;
		}
		try {
			const files = discoverLogFiles(claudeDir);
			const showProgress =
				!opts.json && process.stderr.isTTY && files.length > 20;
			const t0 = Date.now();
			const update = await updateSearchIndex(
				sdb,
				files,
				showProgress
					? (done, total) => {
							if (done % 10 === 0 || done === total)
								process.stderr.write(
									`\r${cErr.dim(`${firstRun ? "Building" : "Updating"} search index… ${done}/${total} files`)}`,
								);
						}
					: undefined,
			);
			if (showProgress) process.stderr.write("\r\x1b[2K");
			if (firstRun && !opts.json)
				process.stderr.write(
					cErr.dim(
						`Built a local search index of your prompts and Claude's replies: ${dbPath}\nRemove it any time with: cctab sessions search --clear\n`,
					),
				);
			if (opts.verbose)
				process.stderr.write(
					cErr.dim(
						`search index: ${dbPath}\nread ${update.filesRead} files, ${update.added} new messages, dropped ${update.removedFiles} deleted transcripts in ${Date.now() - t0} ms\n`,
					),
				);

			// --project narrows the search itself, so other projects can't fill the cap.
			const inProject = opts.project
				? listSessions(db, { project: opts.project }).map((s) => s.id)
				: undefined;
			const hits = searchMessages(sdb, query, {
				...range,
				limit: HIT_CAP,
				sessionIds: inProject,
			});
			const bySession = new Map<string, SearchHit[]>();
			for (const h of hits) {
				const list = bySession.get(h.sessionId);
				if (list) list.push(h);
				else bySession.set(h.sessionId, [h]);
			}
			const sessions = new Map(
				listSessions(db, { ids: [...bySession.keys()] }).map((s) => [s.id, s]),
			);
			const ranked = [...bySession.entries()]; // best match first
			const shown = ranked.slice(0, limit);

			if (opts.json) {
				return JSON.stringify(
					{
						query,
						totalSessions: ranked.length,
						sessions: shown.map(([id, list]) => ({
							...(sessions.has(id)
								? sessionJson(sessions.get(id) as SessionSummary)
								: { id }),
							matches: list.length,
							snippets: list.slice(0, PER_SESSION).map((h) => ({
								role: h.role,
								subagent: h.sidechain,
								time: new Date(h.ts).toISOString(),
								text: opts.rawMarks
									? h.snippet
									: h.snippet
											.replaceAll(MARK_START, "**")
											.replaceAll(MARK_END, "**"),
							})),
						})),
					},
					null,
					2,
				);
			}
			if (shown.length === 0)
				return `No messages match ${JSON.stringify(query)}.`;
			const lines: string[] = [];
			for (const [id, list] of shown) {
				const s = sessions.get(id);
				const head = [
					pc.bold(s?.title ?? "(untitled)"),
					s ? baseName(s.project) : null,
					s ? localDateTime(s.lastActive) : null,
					pc.dim(shortId(id)),
				].filter(Boolean);
				lines.push(head.join(pc.dim(" · ")));
				for (const h of list.slice(0, PER_SESSION)) {
					const who =
						h.role === "you" ? "You" : h.sidechain ? "Agent" : "Claude";
					const label = `  ${who.padEnd(6)} `;
					lines.push(
						pc.dim(label) + highlight(clip(h.snippet, width - label.length)),
					);
				}
				if (list.length > PER_SESSION)
					lines.push(
						pc.dim(
							`  … ${list.length - PER_SESSION} more match${list.length - PER_SESSION === 1 ? "" : "es"}`,
						),
					);
				lines.push("");
			}
			const more = ranked.length - shown.length;
			lines.push(
				pc.dim(
					`${hits.length >= HIT_CAP ? `${HIT_CAP}+` : hits.length} matching messages in ${ranked.length} session${ranked.length === 1 ? "" : "s"}${more > 0 ? ` (${more} not shown; use --limit)` : ""}. Open one: cctab sessions show <id>`,
				),
			);
			return lines.join("\n");
		} finally {
			sdb.close();
		}
	});
}

/** Cuts a snippet to `max` visible characters, keeping highlight markers balanced. */
export function clip(snippet: string, max: number): string {
	if (!Number.isFinite(max)) return snippet;
	let visible = 0;
	let open = false;
	let i = 0;
	for (; i < snippet.length; i++) {
		const ch = snippet[i];
		if (ch === MARK_START) open = true;
		else if (ch === MARK_END) open = false;
		else if (++visible > Math.max(10, max - 1)) break;
	}
	if (i >= snippet.length) return snippet;
	return `${snippet.slice(0, i)}${open ? MARK_END : ""}…`;
}

const highlight = (s: string) =>
	s.replace(
		new RegExp(`${MARK_START}([^${MARK_END}]*)${MARK_END}`, "g"),
		(_m, w: string) => pc.bold(pc.yellow(w)),
	);
