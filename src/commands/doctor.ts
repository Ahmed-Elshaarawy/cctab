import fs from "node:fs";
import type { Command } from "commander";
import { discoverLogFiles } from "../core/discover.js";
import {
	brokenImports,
	buildReport,
	type DoctorReport,
	type Fix,
	MIN_TOKENS,
	readClaudeConfig,
	type SourceReport,
} from "../core/doctor.js";
import { resolveClaudeDir } from "../core/paths.js";
import { resolveSession, sessionFiles } from "../core/sessions.js";
import { readStartup, type StartupProfile } from "../core/startup.js";
import { countUsage } from "../core/usage-of.js";
import { cErr, c as pc } from "../utils/colors.js";
import { localDateTime } from "../utils/dates.js";
import { baseName } from "../utils/format.js";
import { type Column, renderTable } from "../utils/table.js";
import { runFix, runUndo } from "./doctor-fix.js";
import { withIndex } from "./sessions-shared.js";
import { outputWidth, UserError } from "./shared.js";

export interface DoctorOptions {
	days?: string;
	session?: string;
	json?: boolean;
	claudeDir?: string;
	verbose?: boolean;
	fix?: boolean;
	undo?: boolean;
	yes?: boolean;
}

export function registerDoctor(program: Command): void {
	program
		.command("doctor")
		.description(
			"Find what fills your context before you type, and what you never use",
		)
		.option("-d, --days <n>", "usage window in days (default 30)")
		.option(
			"--session <session>",
			"analyze this session's startup (default: your latest)",
		)
		.option("--json", "machine-readable output")
		.option("--fix", "apply the suggestions cctab can apply (asks first)")
		.option("--undo", "revert the last --fix")
		.option("-y, --yes", "with --fix: apply without asking")
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show details on stderr")
		.addHelpText(
			"after",
			`
Claude Code loads skill and agent descriptions, MCP tool names and instructions,
hook output, and your CLAUDE.md files into every session before your first prompt.
doctor measures each of those in your latest session, groups them by plugin, MCP
server, or connector, and compares them with what you actually used.

Examples:
  $ cctab doctor
  $ cctab doctor --days 90
  $ cctab doctor --session last --json
  $ cctab doctor --fix         switch off unused plugins, hide unused skills
  $ cctab doctor --undo

--fix changes only documented keys in settings.json: enabledPlugins (plugins)
and skillOverrides (your own skills). It asks about each change, keeps a
backup, and --undo reverts it. MCP servers and claude.ai connectors are
switched off in Claude Code with /mcp; doctor says which ones.`,
		)
		.action(async (opts: DoctorOptions) => {
			if (opts.undo) {
				runUndo();
				return;
			}
			if (!opts.fix) {
				process.stdout.write(`${await runDoctor(opts)}\n`);
				return;
			}
			if (opts.json) throw new UserError("--fix and --json can't be combined.");
			const a = await analyze(opts);
			process.stdout.write(
				`${renderReport(a.report, a.broken, outputWidth())}\n\n`,
			);
			await runFix(a.claudeDir, a.report.suggestions, { yes: opts.yes });
		});
}

/**
 * The latest session that recorded its startup: of the 20 most recently written transcripts,
 * the one with the newest start among those with startup attachments (a resumed or very old
 * session may have none), else the newest with a response at all.
 */
async function latestProfile(
	claudeDir: string,
	plugins: string[],
): Promise<StartupProfile | null> {
	const mains = discoverLogFiles(claudeDir)
		.filter((f) => !f.isSubagent)
		.map((f) => {
			try {
				return { path: f.path, mtime: fs.statSync(f.path).mtimeMs };
			} catch {
				return null;
			}
		})
		.filter((x): x is { path: string; mtime: number } => x !== null)
		.sort((a, b) => b.mtime - a.mtime);
	let best: StartupProfile | null = null;
	let fallback: StartupProfile | null = null;
	for (const m of mains.slice(0, 20)) {
		const p = await readStartup(m.path, plugins);
		if (!p) continue;
		if (!fallback || (p.ts ?? 0) > (fallback.ts ?? 0)) fallback = p;
		if (p.items.length > 0 && (!best || (p.ts ?? 0) > (best.ts ?? 0))) best = p;
	}
	return best ?? fallback;
}

export async function runDoctor(
	opts: DoctorOptions,
	now = Date.now(),
	width = outputWidth(),
): Promise<string> {
	const { report, broken } = await analyze(opts, now);
	if (opts.json)
		return JSON.stringify({ ...report, brokenImports: broken }, null, 2);
	return renderReport(report, broken, width);
}

export interface Analysis {
	report: DoctorReport;
	broken: { file: string; ref: string }[];
	claudeDir: string;
}

export async function analyze(
	opts: DoctorOptions,
	now = Date.now(),
): Promise<Analysis> {
	const days = opts.days ? Number.parseInt(opts.days, 10) : 30;
	if (!Number.isFinite(days) || days < 1)
		throw new UserError("--days must be a positive number.");
	const claudeDir = resolveClaudeDir(opts.claudeDir);
	if (!fs.existsSync(claudeDir))
		throw new UserError(
			`Claude Code data folder not found: ${claudeDir}\nUse --claude-dir <path> or set CLAUDE_CONFIG_DIR.`,
		);
	const config = readClaudeConfig(claudeDir);
	const plugins = config.plugins.map((p) => p.name);

	let profile: StartupProfile | null;
	if (opts.session) {
		const ref = opts.session;
		const main = await withIndex(opts, (db) => {
			const s = resolveSession(db, ref);
			return sessionFiles(db, s.id).find((f) => !f.isSubagent)?.path;
		});
		if (!main || !fs.existsSync(main))
			throw new UserError(
				"That session's transcript is gone, so its startup can't be read.",
			);
		profile = await readStartup(main, plugins);
	} else profile = await latestProfile(claudeDir, plugins);
	if (!profile)
		throw new UserError(
			"No session with a response found yet. Use Claude Code once, then run cctab doctor.",
		);

	const files = discoverLogFiles(claudeDir);
	const progress = !opts.json && process.stderr.isTTY;
	if (progress)
		process.stderr.write(cErr.dim(`Reading ${days} days of sessions…`));
	const t0 = Date.now();
	const usage = await countUsage(files, now - days * 86_400_000, now);
	if (progress) process.stderr.write("\r\x1b[2K");
	if (opts.verbose)
		process.stderr.write(
			cErr.dim(`usage scan: ${files.length} files in ${Date.now() - t0} ms\n`),
		);

	const report = buildReport({ profile, config, usage, days });
	const memoryFiles = profile.items
		.filter((i) => i.kind === "memory")
		.map((i) => i.name);
	const broken = brokenImports(memoryFiles);
	return { report, broken, claudeDir };
}

/** Sources smaller than this share one table row. */
const SMALL_TOKENS = 50;

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

const KIND_LABEL: Record<string, string> = {
	plugin: "plugin",
	mcp: "MCP server",
	connector: "connector",
	standalone: "yours",
	"built-in": "Claude Code",
	hook: "hook",
	memory: "memory",
};

const ITEM_LABEL: Record<string, [string, string]> = {
	skill: ["skill", "skills"],
	agent: ["agent", "agents"],
	tool: ["tool", "tools"],
	instructions: ["instructions", "instructions"],
	hook: ["hook output", "hook outputs"],
	memory: ["file", "files"],
};

const loads = (s: SourceReport) =>
	Object.entries(s.items)
		.map(([kind, n]) => {
			const [one, many] = ITEM_LABEL[kind] ?? [kind, kind];
			return kind === "instructions" ? one : `${n} ${n === 1 ? one : many}`;
		})
		.join(" · ");

export function fixText(fix: Fix): string {
	switch (fix.kind) {
		case "disable-plugin":
			return `cctab doctor --fix can switch it off (settings.json enabledPlugins["${fix.key}"] = false).`;
		case "skills-off":
			return `cctab doctor --fix can hide them (settings.json skillOverrides: "off"): ${fix.skills.slice(0, 6).join(", ")}${fix.skills.length > 6 ? `, +${fix.skills.length - 6} more` : ""}.`;
		case "manual":
			return fix.how;
	}
}

function renderReport(
	r: DoctorReport,
	broken: { file: string; ref: string }[],
	width: number,
): string {
	const where = [
		r.session.cwd ? baseName(r.session.cwd) : null,
		r.session.ts ? localDateTime(r.session.ts) : null,
	]
		.filter(Boolean)
		.join(", ");
	const itself = Math.max(0, r.baselineTokens - r.measuredTokens);
	const lines = [
		`${pc.bold("Startup context")} ${pc.dim(`of your latest session${where ? ` (${where})` : ""}`)}`,
		"",
		`Every session starts with ${pc.bold(`${k(r.baselineTokens)} tokens`)} before your first prompt:`,
		`  ${k(r.measuredTokens).padStart(6)}  plugins, MCP servers, skills, agents, hooks, CLAUDE.md ${pc.dim("(below, ≈)")}`,
		`  ${k(itself).padStart(6)}  Claude Code itself ${pc.dim("(system prompt and built-in tool definitions)")}`,
		"",
	];
	const columns: Column[] = [
		{ header: "Source", priority: 0, maxWidth: 34 },
		{ header: "Kind", priority: 2 },
		{ header: "≈Tokens", align: "right", priority: 0 },
		{ header: "Loads", priority: 3, maxWidth: 40 },
		{ header: `Used (${r.window.days} d)`, align: "right", priority: 1 },
	];
	// Tiny sources (a connector's two tool names) go on one line; --json lists them all.
	const small = r.sources.filter(
		(s) => s.tokens > 0 && s.tokens < SMALL_TOKENS,
	);
	const rows = r.sources
		.filter((s) => s.tokens >= SMALL_TOKENS)
		.map((s) => [
			s.source.name,
			KIND_LABEL[s.source.kind] ?? s.source.kind,
			k(s.tokens),
			loads(s),
			s.uses === null
				? pc.dim("—")
				: s.uses === 0
					? pc.yellow("0")
					: String(s.uses),
		]);
	if (small.length > 0) {
		const kinds = [
			...new Set(small.map((s) => KIND_LABEL[s.source.kind] ?? s.source.kind)),
		];
		rows.push([
			pc.dim(`${small.length} more`),
			pc.dim(kinds.length > 2 ? "mixed" : kinds.join(", ")),
			pc.dim(k(small.reduce((n, s) => n + s.tokens, 0))),
			pc.dim(`under ${SMALL_TOKENS} tokens each`),
			pc.dim("—"),
		]);
	}
	lines.push(
		rows.length === 0
			? pc.dim(
					"This session recorded no plugins, MCP servers, skills, or memory files at startup.",
				)
			: renderTable(columns, rows, {
					width,
					style: { header: pc.bold, dim: pc.dim, bold: pc.bold },
				}),
	);
	lines.push("");
	if (r.suggestions.length === 0) {
		lines.push(
			pc.green(
				`Nothing worth trimming: every source above ${MIN_TOKENS} tokens was used in the last ${r.window.days} days.`,
			),
		);
	} else {
		const save = r.suggestions.reduce((n, s) => n + s.tokens, 0);
		lines.push(
			`${pc.bold("Suggestions")} ${pc.dim(`(up to ≈${k(save)} tokens less in every session)`)}`,
		);
		r.suggestions.forEach((s, i) => {
			const what =
				s.source.kind === "standalone"
					? `Hide ${s.fix.kind === "skills-off" ? s.fix.skills.length : ""} of your skills you didn't use`
					: `${s.source.kind === "plugin" ? "Disable plugin" : s.source.kind === "mcp" ? "Disable MCP server" : "Disable"} ${s.source.name}`;
			const why =
				s.reason === "unused"
					? `unused in ${r.window.days} days`
					: `used ${s.uses}× in ${r.window.days} days`;
			lines.push(`  ${i + 1}. ${what}: ≈${k(s.tokens)} tokens, ${why}.`);
			lines.push(pc.dim(`     ${fixText(s.fix)}`));
		});
	}
	if (broken.length > 0) {
		lines.push("", pc.bold("Broken @imports in CLAUDE.md"));
		for (const b of broken)
			lines.push(`  ${b.file}: @${b.ref} ${pc.yellow("(not found)")}`);
	}
	lines.push(
		"",
		pc.dim(
			`Usage counts skill uses, tool calls, and subagent launches in ${r.window.sessions} sessions. Tokens are estimated from text length; the total is exact.`,
		),
	);
	return lines.join("\n");
}
