// What Claude Code loads into context before the first prompt, item by item, with where each
// item comes from. Read from the "attachment" records a transcript starts with (see
// docs/log-format.md §10). Text content is only measured, never kept.
import { readLines } from "./lines.js";

export type ItemKind =
	| "skill"
	| "tool"
	| "instructions"
	| "agent"
	| "hook"
	| "memory";
export type SourceKind =
	| "plugin" // a Claude Code plugin (name as in enabledPlugins, without @marketplace)
	| "mcp" // an MCP server you configured
	| "connector" // a claude.ai connector
	| "standalone" // your own skill or agent (~/.claude or the project)
	| "built-in" // ships with Claude Code
	| "hook" // a hook that isn't from a plugin
	| "memory"; // a CLAUDE.md / memory file

export interface Source {
	kind: SourceKind;
	name: string;
}

export interface ContextItem {
	kind: ItemKind;
	name: string;
	source: Source;
	/** Characters this item adds to the context. */
	chars: number;
	/** For hook output: the hook event that produced it (SessionStart, UserPromptSubmit, …). */
	event?: string;
}

export interface StartupProfile {
	sessionId: string | null;
	cwd: string | null;
	ts: number | null;
	/** Input tokens of the first response (input + cache read + cache write): the real total. */
	baselineTokens: number | null;
	items: ContextItem[];
	/**
	 * Commands of the SessionStart hooks that ran. Plugin hooks are logged unexpanded
	 * ("${CLAUDE_PLUGIN_ROOT}/…"), so callers match them against installed plugins.
	 */
	hookCommands: string[];
}

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] =>
	Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : "")) : [];
const len = (v: unknown): number => (typeof v === "string" ? v.length : 0);

/** "alpha-plugin:review" → plugin "alpha-plugin"; "notes" → standalone. */
function prefixedSource(name: string, builtIn: Set<string>): Source {
	const i = name.indexOf(":");
	if (i > 0) return { kind: "plugin", name: name.slice(0, i) };
	return builtIn.has(name)
		? { kind: "built-in", name: "Claude Code" }
		: { kind: "standalone", name };
}

/**
 * Source of a tool name. MCP tools are mcp__<server>__<tool>; plugin servers are
 * mcp__plugin_<plugin>_<server>__…, claude.ai connectors mcp__claude_ai_<Name>__….
 */
export function toolSource(tool: string, plugins: string[] = []): Source {
	const m = /^mcp__(.+?)__/.exec(tool);
	if (!m?.[1]) return { kind: "built-in", name: "Claude Code" };
	const server = m[1];
	if (server.startsWith("plugin_")) {
		const rest = server.slice("plugin_".length);
		const known = plugins
			.filter((p) => rest.startsWith(`${p}_`) || rest === p)
			.sort((a, b) => b.length - a.length)[0];
		if (known) return { kind: "plugin", name: known };
		const cut = rest.lastIndexOf("_");
		return { kind: "plugin", name: cut > 0 ? rest.slice(0, cut) : rest };
	}
	if (server.startsWith("claude_ai_"))
		return {
			kind: "connector",
			name: `claude.ai ${server.slice("claude_ai_".length).replace(/_/g, " ")}`,
		};
	return { kind: "mcp", name: server };
}

/** Source of an MCP server as named in mcp_instructions_delta ("weather", "claude.ai Drive", "plugin:x:y"). */
function serverSource(name: string, plugins: string[]): Source {
	if (name.startsWith("claude.ai ")) return { kind: "connector", name };
	const p = /^plugin:([^:]+):/.exec(name);
	if (p?.[1]) return { kind: "plugin", name: p[1] };
	const viaTool = toolSource(`mcp__${name}__x`, plugins);
	return viaTool.kind === "plugin" ? viaTool : { kind: "mcp", name };
}

/**
 * The plugin a hook command runs from: …/plugins/cache/<marketplace>/<plugin>/…, or a
 * marketplace checkout …/plugins/marketplaces/<marketplace>/[plugins/]<plugin>/….
 * With a list of installed plugins, only those names are accepted.
 */
export function pluginFromPath(
	command: string,
	plugins: string[] = [],
): string | null {
	const m =
		/[\\/]plugins[\\/](cache|marketplaces)[\\/][^\\/]+[\\/](?:(plugins)[\\/])?([^\\/\s"']+)/.exec(
			command,
		);
	if (!m) return null;
	// In the cache, a plugin folder may itself be called "plugins".
	const name = m[1] === "cache" && m[2] ? m[2] : (m[3] ?? null);
	if (!name) return null;
	return plugins.length === 0 || plugins.includes(name) ? name : null;
}

/**
 * The key an MCP server's tools are named by: Claude Code turns every character outside
 * [A-Za-z0-9_-] into "_" (so "claude.ai monday.com" → mcp__claude_ai_monday_com__…).
 */
export function serverKey(source: Source): string {
	const norm = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
	if (source.kind === "connector")
		return `claude_ai_${norm(source.name.replace(/^claude\.ai /, ""))}`;
	return norm(source.name);
}

/** Gives tool items the real server name from the instructions (tool names lose "." and " "). */
export function unifyServerNames(items: ContextItem[]): ContextItem[] {
	const real = new Map<string, Source>();
	for (const i of items)
		if (
			i.kind === "instructions" &&
			(i.source.kind === "mcp" || i.source.kind === "connector")
		)
			real.set(`${i.source.kind}\u0000${serverKey(i.source)}`, i.source);
	return items.map((i) => {
		if (i.source.kind !== "mcp" && i.source.kind !== "connector") return i;
		const r = real.get(`${i.source.kind}\u0000${serverKey(i.source)}`);
		return r ? { ...i, source: r } : i;
	});
}

/** Items in one session-start attachment. `hookPlugins` maps hook toolUseIDs to plugins. */
export function attachmentItems(
	a: Rec,
	plugins: string[],
	hookPlugins: Map<string, string>,
): ContextItem[] {
	switch (a.type) {
		case "skill_listing": {
			// One "- name: description" entry per skill; descriptions may span lines.
			const content = typeof a.content === "string" ? a.content : "";
			const names = new Set(strs(a.names));
			const out: ContextItem[] = [];
			for (const entry of content.split(/\n(?=- )/)) {
				// "- name: description" or a bare "- name"; names may contain ":" but not ": ".
				const first = entry.split("\n")[0] ?? "";
				if (!first.startsWith("- ")) continue;
				// An alias may follow in parentheses: "- graphify (graphify-windows): …".
				const name = first
					.slice(2)
					.split(": ")[0]
					?.replace(/\s*\([^)]*\)\s*$/, "")
					.trim();
				if (!name || (names.size > 0 && !names.has(name))) continue;
				out.push({
					kind: "skill",
					name,
					source: prefixedSource(name, new Set()),
					chars: entry.length + 1,
				});
			}
			return out;
		}
		case "deferred_tools_delta": {
			const names = strs(a.addedNames);
			const lines = strs(a.addedLines);
			const out: ContextItem[] = names.map((name, i) => ({
				kind: "tool",
				name,
				source: toolSource(name, plugins),
				chars: (lines[i] ?? name).length + 1,
			}));
			// Tools whose full definitions were loaded up front.
			if (Array.isArray(a.surfacedDefinitions))
				for (const d of a.surfacedDefinitions) {
					if (!isObj(d) || typeof d.name !== "string") continue;
					out.push({
						kind: "tool",
						name: d.name,
						source: toolSource(d.name, plugins),
						chars: len(d.listing) + JSON.stringify(d.definition ?? "").length,
					});
				}
			return out;
		}
		case "mcp_instructions_delta": {
			const blocks = strs(a.addedBlocks);
			return strs(a.addedNames).map((name, i) => ({
				kind: "instructions",
				name,
				source: serverSource(name, plugins),
				chars: (blocks[i] ?? "").length,
			}));
		}
		case "agent_listing_delta": {
			const lines = strs(a.addedLines);
			const builtIn = new Set([
				...strs(a.builtInTypes),
				...strs(a.builtInPluginTypes),
			]);
			return strs(a.addedTypes).map((name, i) => ({
				kind: "agent",
				name,
				source: prefixedSource(name, builtIn),
				chars: (lines[i] ?? "").length + 1,
			}));
		}
		case "hook_additional_context": {
			const content = Array.isArray(a.content)
				? strs(a.content).join("\n")
				: typeof a.content === "string"
					? a.content
					: "";
			const hookName = typeof a.hookName === "string" ? a.hookName : "hook";
			const event =
				typeof a.hookEvent === "string"
					? a.hookEvent
					: hookName.split(":")[0] || undefined;
			const plugin =
				typeof a.toolUseID === "string"
					? hookPlugins.get(a.toolUseID)
					: undefined;
			return [
				{
					kind: "hook",
					name: hookName,
					source: plugin
						? { kind: "plugin", name: plugin }
						: { kind: "hook", name: hookName },
					chars: content.length,
					...(event ? { event } : {}),
				},
			];
		}
		case "instructions": {
			if (!Array.isArray(a.files)) return [];
			return a.files.filter(isObj).map((f) => {
				const p = typeof f.path === "string" ? f.path : "(unknown)";
				return {
					kind: "memory" as const,
					name: p,
					source: { kind: "memory" as const, name: p },
					chars: len(f.content),
				};
			});
		}
		default:
			return [];
	}
}

/**
 * Reads the start of a main transcript: attachments up to the first response, and that
 * response's input size. Returns null when the file has no response yet.
 */
export async function readStartup(
	file: string,
	plugins: string[] = [],
): Promise<StartupProfile | null> {
	const attachments: Rec[] = [];
	const hookPlugins = new Map<string, string>();
	const profile: StartupProfile = {
		sessionId: null,
		cwd: null,
		ts: null,
		baselineTokens: null,
		items: [],
		hookCommands: [],
	};
	let lines = 0;
	for await (const { line } of readLines(file)) {
		// Startup is the first few hundred lines; don't read a whole long transcript.
		if (++lines > 5000) break;
		const isAttachment = line.includes('"type":"attachment"');
		const isAssistant =
			line.includes('"type":"assistant"') && line.includes('"usage"');
		if (!isAttachment && !isAssistant) continue;
		let r: unknown;
		try {
			r = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isObj(r) || r.isSidechain === true) continue;
		profile.sessionId ??= typeof r.sessionId === "string" ? r.sessionId : null;
		profile.cwd ??= typeof r.cwd === "string" ? r.cwd : null;
		if (profile.ts === null && typeof r.timestamp === "string") {
			const t = Date.parse(r.timestamp);
			if (!Number.isNaN(t)) profile.ts = t;
		}
		if (r.type === "attachment" && isObj(r.attachment)) {
			const a = r.attachment;
			attachments.push(a);
			if (
				a.type === "hook_success" &&
				a.hookEvent === "SessionStart" &&
				typeof a.command === "string" &&
				!profile.hookCommands.includes(a.command)
			)
				profile.hookCommands.push(a.command);
			if (
				a.type === "hook_success" &&
				typeof a.toolUseID === "string" &&
				typeof a.command === "string"
			) {
				const plugin = pluginFromPath(a.command, plugins);
				if (plugin) hookPlugins.set(a.toolUseID, plugin);
			}
			continue;
		}
		if (r.type === "assistant" && isObj(r.message) && isObj(r.message.usage)) {
			const u = r.message.usage;
			const n = (k: string) =>
				typeof u[k] === "number" ? (u[k] as number) : 0;
			const total =
				n("input_tokens") +
				n("cache_read_input_tokens") +
				n("cache_creation_input_tokens");
			if (total > 0) {
				profile.baselineTokens = total;
				break;
			}
		}
	}
	if (profile.baselineTokens === null) return null;
	const items: ContextItem[] = [];
	for (const a of attachments)
		items.push(...attachmentItems(a, plugins, hookPlugins));
	profile.items = unifyServerNames(items);
	return profile;
}
