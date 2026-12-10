// Reads the conversation in a transcript: what the user typed and what Claude wrote.
// All knowledge of user/assistant message shapes lives here (see docs/log-format.md §4).
// No zod: records are read defensively, so an unknown shape is skipped, never fatal.
import { readLines } from "./lines.js";

export type TranscriptEntry =
	/** Something the user typed. */
	| {
			kind: "prompt";
			uuid: string;
			ts: number;
			text: string;
			images: number;
			sidechain: boolean;
	  }
	/** A slash command (/clear, /model …) or a `!` shell command typed by the user. */
	| {
			kind: "command";
			uuid: string;
			ts: number;
			name: string;
			args: string;
			sidechain: boolean;
	  }
	| { kind: "interrupted"; uuid: string; ts: number; sidechain: boolean }
	/** Claude Code summarized (compacted) the conversation here. */
	| { kind: "compacted"; uuid: string; ts: number; sidechain: boolean }
	| {
			kind: "text";
			uuid: string;
			ts: number;
			text: string;
			model: string | null;
			sidechain: boolean;
	  }
	| {
			kind: "thinking";
			uuid: string;
			ts: number;
			text: string;
			sidechain: boolean;
	  }
	| {
			kind: "tool";
			uuid: string;
			ts: number;
			name: string;
			summary: string;
			sidechain: boolean;
	  };

type Rec = Record<string, unknown>;

const isObj = (v: unknown): v is Rec =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Text Claude Code injects into "user" records. Never something the user typed. */
const INJECTED_TAGS = [
	"system-reminder",
	"task-notification",
	"local-command-caveat",
	"local-command-stdout",
	"local-command-stderr",
	"bash-stdout",
	"bash-stderr",
	"user-memory-input",
	// Context the IDE extensions attach next to what the user typed
	"ide_opened_file",
	"ide_selection",
	"ide_diagnostics",
];
const INJECTED = new RegExp(`^\\s*<(${INJECTED_TAGS.join("|")})[\\s>]`);
/** Claude Code writes slash commands as <command-message>/<command-name> tags at the very start. */
const COMMAND_START = /^\s*<command-(name|message)>/;
const COMMAND = /<command-name>\s*([^<]*?)\s*<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
const BASH_INPUT = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/;
const INTERRUPTED = /^\s*\[Request interrupted by user/;

function timestamp(r: Rec): number | null {
	const t = Date.parse(str(r.timestamp) ?? "");
	return Number.isNaN(t) ? null : t;
}

/** Entries for one "user" record: a typed prompt, a command, or nothing (tool results, injected text). */
export function userEntries(r: Rec): TranscriptEntry[] {
	const ts = timestamp(r);
	const uuid = str(r.uuid);
	if (ts === null || !uuid || r.isMeta === true) return [];
	const sidechain = r.isSidechain === true;
	if (r.isCompactSummary === true)
		return [{ kind: "compacted", uuid, ts, sidechain }];
	// Other transcript-only records (UI notes) aren't conversation.
	if (r.isVisibleInTranscriptOnly === true) return [];
	const message = isObj(r.message) ? r.message : null;
	if (!message) return [];

	const content = message.content;
	const texts: string[] = [];
	let images = 0;
	// Each text block is judged on its own: injected blocks can sit next to typed text.
	const add = (t: string) => {
		if (!INJECTED.test(t)) texts.push(t);
	};
	if (typeof content === "string") add(content);
	else if (Array.isArray(content)) {
		for (const b of content) {
			if (!isObj(b)) continue;
			if (b.type === "tool_result") return []; // tool output, not typed by the user
			if (b.type === "text" && typeof b.text === "string") add(b.text);
			else if (b.type === "image") images++;
		}
	}
	const text = texts.join("\n\n");
	if (!text.trim() && images === 0) return [];
	if (INTERRUPTED.test(text))
		return [{ kind: "interrupted", uuid, ts, sidechain }];
	const bash = BASH_INPUT.exec(text);
	if (bash)
		return [
			{
				kind: "command",
				uuid,
				ts,
				name: "!",
				args: (bash[1] ?? "").trim(),
				sidechain,
			},
		];
	const cmd = COMMAND_START.test(text) ? COMMAND.exec(text) : null;
	if (cmd?.[1]) {
		const args = (COMMAND_ARGS.exec(text)?.[1] ?? "").trim();
		return [{ kind: "command", uuid, ts, name: cmd[1], args, sidechain }];
	}
	return [{ kind: "prompt", uuid, ts, text: text.trim(), images, sidechain }];
}

const firstLine = (s: string, max = 120): string => {
	const line = s.trim().split("\n")[0] ?? "";
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** A one-line description of a tool call, from the most telling input field. */
export function toolSummary(input: unknown): string {
	if (!isObj(input)) return "";
	for (const key of [
		"command",
		"file_path",
		"path",
		"pattern",
		"url",
		"query",
		"description",
		"prompt",
	]) {
		const v = str(input[key]);
		if (v) return firstLine(v);
	}
	for (const v of Object.values(input)) {
		const s = str(v);
		if (s) return firstLine(s);
	}
	return "";
}

/** Entries for one "assistant" record (Claude Code writes one content block per line). */
export function assistantEntries(r: Rec): TranscriptEntry[] {
	const ts = timestamp(r);
	const uuid = str(r.uuid);
	const message = isObj(r.message) ? r.message : null;
	if (ts === null || !uuid || !message || !Array.isArray(message.content))
		return [];
	const model = str(message.model);
	if (model === "<synthetic>") return []; // API error placeholders
	const sidechain = r.isSidechain === true;
	const out: TranscriptEntry[] = [];
	for (const [i, b] of message.content.entries()) {
		if (!isObj(b)) continue;
		const id = message.content.length > 1 ? `${uuid}:${i}` : uuid;
		if (b.type === "text" && typeof b.text === "string" && b.text.trim())
			out.push({
				kind: "text",
				uuid: id,
				ts,
				text: b.text.trim(),
				model,
				sidechain,
			});
		else if (
			b.type === "thinking" &&
			typeof b.thinking === "string" &&
			b.thinking.trim()
		)
			out.push({
				kind: "thinking",
				uuid: id,
				ts,
				text: b.thinking.trim(),
				sidechain,
			});
		else if (b.type === "tool_use") {
			const name = str(b.name) ?? "tool";
			out.push({
				kind: "tool",
				uuid: id,
				ts,
				name,
				summary: toolSummary(b.input),
				sidechain,
			});
		}
	}
	return out;
}

/** Entries for any record type; unknown types give nothing. */
export function recordEntries(r: unknown): TranscriptEntry[] {
	if (!isObj(r)) return [];
	if (r.type === "user") return userEntries(r);
	if (r.type === "assistant") return assistantEntries(r);
	return [];
}

/**
 * Cheap pre-check before JSON.parse: tool-result lines are most of a transcript's bytes and never
 * hold conversation text, so skip them unparsed.
 */
export function mayHoldConversation(line: string): boolean {
	if (line.includes('"toolUseResult"')) return false;
	return line.includes('"type":"user"') || line.includes('"type":"assistant"');
}

/** Streams a transcript's conversation in file order. Repeated records (same uuid) appear once. */
/**
 * Entries per line with the byte offset after it, for incremental readers.
 * `seen` dedups repeated records (pass the same set across calls on one file).
 */
export async function* readTranscriptLines(
	path: string,
	start = 0,
	seen = new Set<string>(),
): AsyncGenerator<{ entries: TranscriptEntry[]; end: number }> {
	for await (const { line, end } of readLines(path, start)) {
		if (!mayHoldConversation(line)) {
			yield { entries: [], end };
			continue;
		}
		let r: unknown;
		try {
			r = JSON.parse(line);
		} catch {
			yield { entries: [], end };
			continue;
		}
		const entries: TranscriptEntry[] = [];
		for (const e of recordEntries(r)) {
			if (seen.has(e.uuid)) continue;
			seen.add(e.uuid);
			entries.push(e);
		}
		yield { entries, end };
	}
}

export async function* readTranscript(
	path: string,
	start = 0,
): AsyncGenerator<TranscriptEntry> {
	for await (const { entries } of readTranscriptLines(path, start))
		yield* entries;
}
