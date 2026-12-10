import { spawn } from "node:child_process";
import fs from "node:fs";
import type { Command } from "commander";
import {
	resolveSession,
	type SessionSummary,
	sessionFiles,
	sessionModels,
} from "../core/sessions.js";
import { readTranscript } from "../core/transcript.js";
import { c as pc } from "../utils/colors.js";
import { localDateTime } from "../utils/dates.js";
import {
	formatCost,
	formatDuration,
	stripControl,
	truncate,
} from "../utils/format.js";
import { type Column, renderTable } from "../utils/table.js";
import {
	type IndexArgs,
	sessionCost,
	sessionJson,
	shortId,
	withIndex,
} from "./sessions-shared.js";
import { outputWidth, UserError } from "./shared.js";

const indexOptions = (sub: Command) =>
	sub
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details on stderr");

export function registerSessionsShow(sessions: Command): void {
	indexOptions(sessions.command("show <session>"))
		.description(
			"Details of one session: when, where, cost per model, first prompt",
		)
		.option("--json", "machine-readable output")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab sessions show last
  $ cctab sessions show 1a2b3c4d
  $ cctab sessions show "login bug"      part of the title`,
		)
		.action(async (ref: string, opts: IndexArgs & { json?: boolean }) => {
			process.stdout.write(`${await runSessionsShow(ref, opts)}\n`);
		});

	indexOptions(sessions.command("resume <session>"))
		.description("Reopen a session in Claude Code, in the folder it ran in")
		.option("--print", "only print the command, don't run it")
		.addHelpText(
			"after",
			`
Runs \`claude --resume <id>\` in the session's project folder.

Examples:
  $ cctab sessions resume last
  $ cctab sessions resume 1a2b3c4d
  $ cctab sessions resume "login bug" --print`,
		)
		.action(async (ref: string, opts: IndexArgs & { print?: boolean }) => {
			const plan = await planResume(ref, opts);
			if (opts.print) {
				process.stdout.write(`${resumeCommandLine(plan)}\n`);
				return;
			}
			process.stderr.write(pc.dim(`Resuming "${plan.label}" in ${plan.cwd}\n`));
			process.exitCode = await runResume(plan);
		});
}

// ── show ───────────────────────────────────────────────────────────────────

/** The first thing the user typed in the main conversation, read from the transcript on demand. */
async function firstPrompt(path: string | undefined): Promise<string | null> {
	if (!path || !fs.existsSync(path)) return null;
	for await (const e of readTranscript(path))
		if (e.kind === "prompt" && !e.sidechain) return e.text;
	return null;
}

export async function runSessionsShow(
	ref: string,
	opts: IndexArgs & { json?: boolean },
	width = outputWidth(),
): Promise<string> {
	return withIndex(opts, async (db) => {
		const s = resolveSession(db, ref);
		const models = sessionModels(db, s.id);
		const files = sessionFiles(db, s.id);
		const main = files.find((f) => !f.isSubagent)?.path;
		const onDisk = main !== undefined && fs.existsSync(main);
		const prompt = await firstPrompt(main);
		if (opts.json) {
			return JSON.stringify(
				{
					...sessionJson(s),
					transcript: main ?? null,
					transcriptOnDisk: onDisk,
					models: models.map((m) => ({
						model: m.model,
						responses: m.responses,
						cost:
							m.responses > 0 && m.unknownCostEvents === m.responses
								? null
								: Math.round(m.cost * 1e6) / 1e6,
					})),
					firstPrompt: prompt,
				},
				null,
				2,
			);
		}
		return renderShow(s, models, main, onDisk, prompt, width);
	});
}

function renderShow(
	s: SessionSummary,
	models: ReturnType<typeof sessionModels>,
	main: string | undefined,
	onDisk: boolean,
	prompt: string | null,
	width: number,
): string {
	const field = (k: string, v: string) => `  ${pc.dim(k.padEnd(11))}${v}`;
	const bg =
		s.backgroundCost > 0
			? pc.dim(` (incl. ${formatCost(s.backgroundCost)} background calls)`)
			: "";
	const lines = [
		pc.bold(s.title ?? "(untitled session)"),
		field("ID", s.id),
		field("Project", s.project + (s.branch ? pc.dim(` (${s.branch})`) : "")),
		field(
			"When",
			`${localDateTime(s.firstActive)} → ${localDateTime(s.lastActive)} ${pc.dim(`(${formatDuration(s.lastActive - s.firstActive)})`)}`,
		),
		field(
			"Activity",
			`${s.prompts} prompt${s.prompts === 1 ? "" : "s"} · ${s.responses} responses${s.subagents ? ` · ${s.subagents} subagent${s.subagents === 1 ? "" : "s"}` : ""}`,
		),
		field("Cost", sessionCost(s) + bg),
		field(
			"Transcript",
			main
				? onDisk
					? main
					: `${main} ${pc.yellow("(deleted by Claude Code; usage is kept)")}`
				: pc.dim("unknown"),
		),
	];
	if (models.length > 0) {
		const columns: Column[] = [
			{ header: "Model", priority: 0, maxWidth: 32 },
			{ header: "Responses", align: "right", priority: 1 },
			{ header: "Cost", align: "right", priority: 0 },
		];
		const rows = models.map((m) => [
			m.model,
			String(m.responses),
			m.responses > 0 && m.unknownCostEvents === m.responses
				? "unknown"
				: formatCost(m.cost),
		]);
		lines.push(
			"",
			renderTable(columns, rows, {
				width,
				style: { header: pc.bold, dim: pc.dim, bold: pc.bold },
			}),
		);
	}
	if (prompt) {
		const one = stripControl(prompt).replace(/\s+/g, " ");
		lines.push(
			"",
			`${pc.dim("First prompt")}  ${truncate(one, Math.max(20, Math.min(width, 200) - 14))}`,
		);
	}
	lines.push(
		"",
		pc.dim(
			`Resume: cctab sessions resume ${shortId(s.id)}  ·  Export: cctab sessions export ${shortId(s.id)} -o session.md`,
		),
	);
	return lines.join("\n");
}

// ── resume ─────────────────────────────────────────────────────────────────

export interface ResumePlan {
	id: string;
	label: string;
	cwd: string;
	command: string;
	args: string[];
}

export async function planResume(
	ref: string,
	opts: IndexArgs,
): Promise<ResumePlan> {
	return withIndex(opts, (db) => {
		const s = resolveSession(db, ref);
		// The id reaches a shell on Windows: accept only the UUIDs Claude Code writes.
		if (
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
				s.id,
			)
		)
			throw new UserError(
				`Not a Claude Code session id: ${JSON.stringify(s.id)}`,
			);
		const cwd = s.project;
		if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
			throw new UserError(
				`The session's project folder no longer exists: ${cwd || "(unknown)"}\nClaude Code resumes a session from the folder it ran in.`,
			);
		}
		return {
			id: s.id,
			label: s.title ?? shortId(s.id),
			cwd,
			command: "claude",
			args: ["--resume", s.id],
		};
	});
}

const quote = (s: string) =>
	/^[\w./:\\-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`;

/** A copy-pasteable command; on Windows for cmd.exe, where `cd` needs /d to change drives. */
export const resumeCommandLine = (
	p: ResumePlan,
	platform = process.platform,
): string =>
	`cd ${platform === "win32" ? "/d " : ""}${quote(p.cwd)} && ${p.command} ${p.args.map(quote).join(" ")}`;

/** Runs Claude Code in the foreground; resolves with its exit code. */
export function runResume(plan: ResumePlan): Promise<number> {
	return new Promise((resolve, reject) => {
		// On Windows `claude` is a .cmd shim, which needs a shell. planResume checked the id is a UUID.
		const child = spawn(plan.command, plan.args, {
			cwd: plan.cwd,
			stdio: "inherit",
			shell: process.platform === "win32",
		});
		child.on("error", () =>
			reject(
				new UserError(
					"Couldn't start `claude`. Is Claude Code installed and on your PATH?",
				),
			),
		);
		child.on("exit", (code) => resolve(code ?? 1));
	});
}
