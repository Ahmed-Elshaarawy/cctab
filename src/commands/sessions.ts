import type { Command } from "commander";
import { listSessions, type SessionSummary } from "../core/sessions.js";
import { c as pc } from "../utils/colors.js";
import { localDateTime, rangeFromArgs } from "../utils/dates.js";
import { baseName } from "../utils/format.js";
import { type Column, renderTable } from "../utils/table.js";
import { registerSessionsExport } from "./sessions-export.js";
import { registerSessionsSearch } from "./sessions-search.js";
import {
	sessionCost,
	sessionJson,
	shortId,
	withIndex,
} from "./sessions-shared.js";
import { registerSessionsShow } from "./sessions-show.js";
import { outputWidth, UserError } from "./shared.js";

export interface SessionsListOptions {
	since?: string;
	until?: string;
	project?: string;
	limit?: string;
	sort?: string;
	json?: boolean;
	claudeDir?: string;
	verbose?: boolean;
}

export function registerSessions(program: Command): void {
	const cmd = program
		.command("sessions")
		.description("Browse, search, resume, and export past Claude Code sessions")
		.enablePositionalOptions()
		.option(
			"-s, --since <date>",
			"active on or after: YYYY-MM-DD, today, yesterday, 7d, 2w",
		)
		.option("-u, --until <date>", "active on or before (same formats)")
		.option("-p, --project <name>", "only projects whose path contains <name>")
		.option("-n, --limit <n>", "how many to show (default 20)")
		.option("--sort <order>", "recent | cost (default recent)")
		.option("--json", "machine-readable output")
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details on stderr")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab sessions                      your 20 most recent sessions
  $ cctab sessions --sort cost -n 10    the 10 most expensive
  $ cctab sessions --project api --since 7d

In the subcommands, <session> is "last", an id or its first characters, or part of the title.`,
		)
		.action(async (opts: SessionsListOptions) => {
			process.stdout.write(`${await runSessionsList(opts)}\n`);
		});
	registerSessionsShow(cmd);
	registerSessionsExport(cmd);
	registerSessionsSearch(cmd);
}

export async function runSessionsList(
	opts: SessionsListOptions,
	now = new Date(),
	width = outputWidth(),
): Promise<string> {
	const limit = opts.limit ? Number.parseInt(opts.limit, 10) : 20;
	if (!Number.isFinite(limit) || limit < 1)
		throw new UserError("--limit must be a positive number.");
	if (opts.sort && opts.sort !== "recent" && opts.sort !== "cost")
		throw new UserError("--sort must be recent or cost.");
	let range = { from: 0, to: Number.MAX_SAFE_INTEGER };
	if (opts.since || opts.until) {
		try {
			range = rangeFromArgs(opts.since, opts.until, now);
		} catch (err) {
			throw new UserError((err as Error).message);
		}
	}
	return withIndex(opts, (db) => {
		const all = listSessions(db, {
			...range,
			project: opts.project,
			sort: opts.sort === "cost" ? "cost" : "recent",
		});
		const shown = all.slice(0, limit);
		if (opts.json)
			return JSON.stringify(
				{ sessions: shown.map(sessionJson), total: all.length },
				null,
				2,
			);
		if (shown.length === 0) return "No sessions found for this selection.";
		return renderSessions(shown, all.length - shown.length, width);
	});
}

function renderSessions(
	rows: SessionSummary[],
	hidden: number,
	width: number,
): string {
	const columns: Column[] = [
		{ header: "Session", priority: 0, maxWidth: 48 },
		{ header: "Project", priority: 3, maxWidth: 24 },
		{ header: "Last active", priority: 1 },
		{ header: "Prompts", align: "right", priority: 4 },
		{ header: "Cost", align: "right", priority: 0 },
		{ header: "ID", priority: 0 },
	];
	const body = rows.map((s) => [
		s.title ?? pc.dim("(untitled)"),
		baseName(s.project),
		localDateTime(s.lastActive),
		String(s.prompts),
		sessionCost(s),
		pc.dim(shortId(s.id)),
	]);
	const notes = [
		hidden > 0 ? `… ${hidden} more (use --limit, --since, or --project)` : null,
		"Details: cctab sessions show <id> · Resume: cctab sessions resume <id>",
	].filter((n): n is string => n !== null);
	return `${renderTable(columns, body, { width, style: { header: pc.bold, dim: pc.dim, bold: pc.bold } })}\n${notes.map((n) => pc.dim(n)).join("\n")}`;
}
