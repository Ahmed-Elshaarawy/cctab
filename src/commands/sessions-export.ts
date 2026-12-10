import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
	resolveSession,
	type SessionSummary,
	sessionFiles,
} from "../core/sessions.js";
import { readTranscript, type TranscriptEntry } from "../core/transcript.js";
import { localDateTime } from "../utils/dates.js";
import {
	type IndexArgs,
	sessionCost,
	sessionJson,
	withIndex,
} from "./sessions-shared.js";
import { UserError } from "./shared.js";

export interface ExportOptions extends IndexArgs {
	format?: string;
	output?: string;
	force?: boolean;
	thinking?: boolean;
	/** commander's --no-tools sets tools: false. */
	tools?: boolean;
	subagents?: boolean;
}

export function registerSessionsExport(sessions: Command): void {
	sessions
		.command("export <session>")
		.description("Write a session's conversation as Markdown or JSON")
		.option(
			"-f, --format <format>",
			"md | json (default md, or from the -o extension)",
		)
		.option("-o, --output <file>", "write to a file instead of stdout")
		.option("--force", "overwrite the output file if it exists")
		.option("--thinking", "include Claude's thinking")
		.option("--no-tools", "leave out tool calls")
		.option("--subagents", "append subagent conversations")
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details on stderr")
		.addHelpText(
			"after",
			`
Exports what you typed and what Claude answered, with one line per tool call.
Tool output and text Claude Code adds behind the scenes are left out.

Examples:
  $ cctab sessions export last -o session.md
  $ cctab sessions export 1a2b3c4d --format json > session.json
  $ cctab sessions export "login bug" --no-tools --subagents`,
		)
		.action(async (ref: string, opts: ExportOptions) => {
			const out = await runSessionsExport(ref, opts);
			if (opts.output) {
				process.stderr.write(`Wrote ${out.path}\n`);
			} else {
				process.stdout.write(
					out.text.endsWith("\n") ? out.text : `${out.text}\n`,
				);
			}
		});
}

interface Part {
	/** null for the main conversation, else the subagent file name. */
	agent: string | null;
	entries: TranscriptEntry[];
}

const keep = (e: TranscriptEntry, o: ExportOptions) =>
	!(e.kind === "thinking" && (!o.thinking || !e.text.trim())) &&
	!(e.kind === "tool" && o.tools === false);

export async function runSessionsExport(
	ref: string,
	opts: ExportOptions,
): Promise<{ text: string; path?: string }> {
	const format =
		opts.format ??
		(opts.output?.toLowerCase().endsWith(".json") ? "json" : "md");
	if (format !== "md" && format !== "json")
		throw new UserError("--format must be md or json.");
	const target = opts.output ? path.resolve(opts.output) : undefined;
	if (target && fs.existsSync(target) && !opts.force)
		throw new UserError(
			`${target} already exists. Use --force to overwrite it.`,
		);

	const { session, files } = await withIndex(opts, (db) => {
		const s = resolveSession(db, ref);
		return { session: s, files: sessionFiles(db, s.id) };
	});
	const main = files.find((f) => !f.isSubagent);
	if (!main || !fs.existsSync(main.path))
		throw new UserError(
			`The transcript of this session is gone${main ? ` (${main.path})` : ""}.\nClaude Code deletes old transcripts (see cleanupPeriodDays); cctab keeps only their usage.`,
		);

	const parts: Part[] = [];
	const read = async (file: string, agent: string | null) => {
		const entries: TranscriptEntry[] = [];
		for await (const e of readTranscript(file)) {
			// Older transcripts keep subagent records inline: they belong with --subagents, not to you.
			if (agent === null && e.sidechain) continue;
			if (keep(e, opts)) entries.push(e);
		}
		parts.push({ agent, entries });
	};
	await read(main.path, null);
	if (opts.subagents)
		for (const f of files)
			if (f.isSubagent && fs.existsSync(f.path))
				await read(f.path, path.basename(f.path, ".jsonl"));

	const text =
		format === "json"
			? exportJson(session, parts)
			: exportMarkdown(session, parts);
	if (target) {
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, text.endsWith("\n") ? text : `${text}\n`);
	}
	return { text, path: target };
}

function exportJson(s: SessionSummary, parts: Part[]): string {
	const entry = (e: TranscriptEntry) => {
		const { uuid: _u, sidechain: _s, ts, ...rest } = e;
		return { ...rest, time: new Date(ts).toISOString() };
	};
	const [main, ...agents] = parts;
	return JSON.stringify(
		{
			session: sessionJson(s),
			entries: (main?.entries ?? []).map(entry),
			...(agents.length > 0
				? {
						subagents: agents.map((a) => ({
							agent: a.agent,
							entries: a.entries.map(entry),
						})),
					}
				: {}),
		},
		null,
		2,
	);
}

const ROLE: Record<TranscriptEntry["kind"], "you" | "claude" | null> = {
	prompt: "you",
	command: "you",
	text: "claude",
	thinking: "claude",
	tool: "claude",
	interrupted: null,
	compacted: null,
};

/** Inline code that survives backticks in the text. */
const code = (t: string) => {
	const longest = (t.match(/`+/g) ?? []).reduce(
		(m, run) => Math.max(m, run.length),
		0,
	);
	if (longest === 0) return `\`${t}\``;
	const fence = "`".repeat(longest + 1);
	return `${fence} ${t} ${fence}`;
};

/** Indents every line of a block, so it can't break the surrounding Markdown structure. */
const quoteBlock = (text: string) =>
	text
		.split("\n")
		.map((l) => (l ? `> ${l}` : ">"))
		.join("\n");

function conversationMarkdown(
	entries: TranscriptEntry[],
	level: string,
): string[] {
	const out: string[] = [];
	let role: "you" | "claude" | null = null;
	for (const e of entries) {
		const r = ROLE[e.kind];
		if (r && r !== role)
			out.push(
				`${level} ${r === "you" ? "You" : "Claude"} · ${localDateTime(e.ts)}`,
			);
		role = r ?? role;
		switch (e.kind) {
			case "prompt":
				out.push(
					e.text +
						(e.images
							? `\n\n_[${e.images} image${e.images === 1 ? "" : "s"}]_`
							: ""),
				);
				break;
			case "command":
				out.push(code(`${e.name} ${e.args}`.trim()));
				break;
			case "text":
				out.push(e.text);
				break;
			case "thinking":
				out.push(`> _Thinking_\n>\n${quoteBlock(e.text)}`);
				break;
			case "tool": {
				// Consecutive tool calls form one tight list.
				const item = `- 🔧 ${code(e.name)}${e.summary ? ` ${e.summary.replace(/`/g, "'")}` : ""}`;
				const prev = out.at(-1);
				if (prev?.startsWith("- 🔧 ")) out[out.length - 1] = `${prev}\n${item}`;
				else out.push(item);
				break;
			}
			case "interrupted":
				out.push("_Interrupted by you._");
				role = null;
				break;
			case "compacted":
				out.push(
					"---\n\n_The conversation was compacted here: earlier messages were summarized for Claude._\n\n---",
				);
				role = null;
				break;
		}
	}
	return out;
}

export function exportMarkdown(s: SessionSummary, parts: Part[]): string {
	const lines = [
		`# ${s.title ?? "Claude Code session"}`,
		"",
		`- **Session:** \`${s.id}\``,
		`- **Project:** \`${s.project}\`${s.branch ? ` (${s.branch})` : ""}`,
		`- **When:** ${localDateTime(s.firstActive)} → ${localDateTime(s.lastActive)}`,
		`- **Cost:** ${sessionCost(s)} at API list prices`,
		"",
	];
	for (const p of parts) {
		if (p.agent) lines.push(`## Subagent: ${p.agent}`, "");
		for (const block of conversationMarkdown(p.entries, p.agent ? "###" : "##"))
			lines.push(block, "");
	}
	lines.push(
		"_Exported with cctab. Tool output and text Claude Code adds behind the scenes are not included._",
	);
	return lines.join("\n");
}
