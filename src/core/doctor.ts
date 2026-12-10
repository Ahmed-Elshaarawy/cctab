// Analysis behind `cctab doctor`: what loads at session start, grouped by where it comes from,
// next to how often each source was actually used. Pure apart from reading Claude Code's own
// config files (settings.json, installed_plugins.json, plugin hooks.json, skill folders).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	type ContextItem,
	type ItemKind,
	type Source,
	type StartupProfile,
	serverKey,
	toolSource,
} from "./startup.js";
import type { UsageCounts } from "./usage-of.js";

/** Rough tokens for measured text (no tokenizer offline); totals are calibrated by the caller. */
export const CHARS_PER_TOKEN = 4;

export interface PluginInfo {
	/** "name@marketplace" as in enabledPlugins. */
	key: string;
	name: string;
	/** The value in ~/.claude/settings.json enabledPlugins, if any. */
	enabledInUserSettings: boolean | null;
	installPath: string | null;
}

export interface ClaudeConfig {
	claudeDir: string;
	plugins: PluginInfo[];
	/** Commands of SessionStart hooks per plugin name (from the plugin's hooks.json). */
	pluginHookCommands: Map<string, string[]>;
	/** skillOverrides from ~/.claude/settings.json. */
	skillOverrides: Record<string, string>;
	disableClaudeAiConnectors: boolean;
	/** MCP servers you configured (user or local scope, from .claude.json). Read only, never written. */
	configuredMcpServers: Set<string>;
}

/** Claude Code's .claude.json: inside $CLAUDE_CONFIG_DIR, or next to ~/.claude. */
function claudeJsonPath(claudeDir: string): string {
	const inside = path.join(claudeDir, ".claude.json");
	if (fs.existsSync(inside) || path.basename(claudeDir) !== ".claude")
		return inside;
	return path.join(path.dirname(claudeDir), ".claude.json");
}

function configuredMcpServers(claudeDir: string): Set<string> {
	const j = readJson(claudeJsonPath(claudeDir));
	const out = new Set<string>();
	if (!isObj(j)) return out;
	if (isObj(j.mcpServers))
		for (const k of Object.keys(j.mcpServers)) out.add(k);
	if (isObj(j.projects))
		for (const p of Object.values(j.projects))
			if (isObj(p) && isObj(p.mcpServers))
				for (const k of Object.keys(p.mcpServers)) out.add(k);
	return out;
}

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec =>
	typeof v === "object" && v !== null && !Array.isArray(v);

function readJson(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** Commands of SessionStart hooks in a hooks.json ({hooks: {SessionStart: [{hooks: [{command}]}]}}). */
function sessionStartCommands(hooksJson: unknown): string[] {
	const root =
		isObj(hooksJson) && isObj(hooksJson.hooks) ? hooksJson.hooks : null;
	const groups =
		root && Array.isArray(root.SessionStart) ? root.SessionStart : [];
	const out: string[] = [];
	for (const g of groups)
		if (isObj(g) && Array.isArray(g.hooks))
			for (const h of g.hooks)
				if (isObj(h) && typeof h.command === "string") out.push(h.command);
	return out;
}

export function readClaudeConfig(claudeDir: string): ClaudeConfig {
	const settings = readJson(path.join(claudeDir, "settings.json"));
	const s = isObj(settings) ? settings : {};
	const enabled = isObj(s.enabledPlugins) ? s.enabledPlugins : {};
	const installed = readJson(
		path.join(claudeDir, "plugins", "installed_plugins.json"),
	);
	const installedPlugins =
		isObj(installed) && isObj(installed.plugins) ? installed.plugins : {};
	const keys = new Set([
		...Object.keys(enabled),
		...Object.keys(installedPlugins),
	]);
	const plugins: PluginInfo[] = [];
	const pluginHookCommands = new Map<string, string[]>();
	for (const key of keys) {
		const name = key.split("@")[0] ?? key;
		const inst = installedPlugins[key];
		const first = Array.isArray(inst) ? inst.find(isObj) : null;
		const installPath =
			first && typeof first.installPath === "string" ? first.installPath : null;
		const value = enabled[key];
		plugins.push({
			key,
			name,
			enabledInUserSettings: typeof value === "boolean" ? value : null,
			installPath,
		});
		if (installPath) {
			const cmds = sessionStartCommands(
				readJson(path.join(installPath, "hooks", "hooks.json")),
			);
			if (cmds.length > 0) pluginHookCommands.set(name, cmds);
		}
	}
	const overrides: Record<string, string> = {};
	if (isObj(s.skillOverrides))
		for (const [k, v] of Object.entries(s.skillOverrides))
			if (typeof v === "string") overrides[k] = v;
	return {
		claudeDir,
		plugins,
		pluginHookCommands,
		skillOverrides: overrides,
		disableClaudeAiConnectors: s.disableClaudeAiConnectors === true,
		configuredMcpServers: configuredMcpServers(claudeDir),
	};
}

/** Your own skill or agent, on disk in ~/.claude or the project; otherwise it ships with Claude Code. */
function isOwn(
	kind: ItemKind,
	name: string,
	claudeDir: string,
	cwd: string | null,
): boolean {
	const roots = [claudeDir, ...(cwd ? [path.join(cwd, ".claude")] : [])];
	for (const r of roots) {
		if (kind === "skill") {
			if (fs.existsSync(path.join(r, "skills", name, "SKILL.md"))) return true;
			if (fs.existsSync(path.join(r, "commands", `${name}.md`))) return true;
		}
		if (kind === "agent" && fs.existsSync(path.join(r, "agents", `${name}.md`)))
			return true;
	}
	return false;
}

/** Fixes the sources readStartup can't know: bundled vs. your own skills/agents, plugin hooks. */
export function resolveSources(
	profile: StartupProfile,
	config: ClaudeConfig,
): ContextItem[] {
	const hookPlugins = new Set<string>();
	let otherHooks = 0;
	for (const cmd of profile.hookCommands) {
		const owner = [...config.pluginHookCommands].find(([, cmds]) =>
			cmds.includes(cmd),
		)?.[0];
		if (owner) hookPlugins.add(owner);
		else otherHooks++;
	}
	return profile.items.map((item) => {
		let source: Source = item.source;
		if (source.kind === "standalone")
			source = isOwn(item.kind, item.name, config.claudeDir, profile.cwd)
				? { kind: "standalone", name: OWN }
				: { kind: "built-in", name: "Claude Code" };
		if (source.kind === "memory") source = { kind: "memory", name: MEMORY };
		// Only SessionStart output can come from the SessionStart hooks we matched to plugins.
		const fromSessionStart =
			item.event === undefined || item.event === "SessionStart";
		if (item.kind === "hook" && source.kind === "hook" && !fromSessionStart)
			source = { kind: "hook", name: `${item.event} hooks` };
		else if (item.kind === "hook" && source.kind === "hook") {
			const [only] = [...hookPlugins];
			if (hookPlugins.size === 1 && otherHooks === 0 && only)
				source = { kind: "plugin", name: only };
			else if (hookPlugins.size > 0)
				source = {
					kind: "hook",
					name: `${item.name} hooks (${[...hookPlugins].join(", ")}${otherHooks ? ` + ${otherHooks} of yours` : ""})`,
				};
		}
		return { ...item, source };
	});
}

/** The single source your own (non-plugin) skills and agents are grouped under. */
export const OWN = "your skills and agents";
/** CLAUDE.md and auto-memory files, grouped. */
export const MEMORY = "CLAUDE.md and memory";

export interface SourceReport {
	source: Source;
	tokens: number;
	/** Items by kind, e.g. {skill: 120, agent: 30}. */
	items: Partial<Record<ItemKind, number>>;
	/** Uses in the window (skills, tool calls, subagent launches). null for sources we can't count. */
	uses: number | null;
	/** How to turn it off, when there's a way. */
	fix: Fix | null;
	/** For your own skills: tokens of the ones you didn't use. */
	unusedTokens: number | null;
}

export type Fix =
	| { kind: "disable-plugin"; key: string } // settings.json enabledPlugins[key] = false
	| { kind: "skills-off"; skills: string[] } // settings.json skillOverrides[skill] = "off"
	| { kind: "manual"; how: string }; // explained, not applied

export interface Suggestion {
	source: Source;
	tokens: number;
	uses: number;
	reason: "unused" | "rarely-used";
	fix: Fix;
}

export interface DoctorReport {
	session: { id: string | null; cwd: string | null; ts: number | null };
	baselineTokens: number;
	/** Measured items, in tokens (≈ chars / 4). */
	measuredTokens: number;
	sources: SourceReport[];
	suggestions: Suggestion[];
	window: { from: number; to: number; days: number; sessions: number };
}

const sourceKey = (s: Source) => `${s.kind}\u0000${s.name}`;

function usesOf(
	source: Source,
	items: ContextItem[],
	usage: UsageCounts,
	plugins: string[],
): number | null {
	const sum = (m: Map<string, number>, pick: (k: string) => boolean) =>
		[...m].reduce((n, [k, v]) => (pick(k) ? n + v : n), 0);
	// Tool names carry the normalized server name ("monday.com" → monday_com).
	const key = serverKey(source);
	const toolFrom = (k: string) => {
		const s = toolSource(k, plugins);
		return s.kind === source.kind && serverKey(s) === key;
	};
	switch (source.kind) {
		case "plugin":
			// A plugin that only adds hook output works through its hooks: we can't count that.
			if (items.every((i) => i.kind === "hook")) return null;
			return (
				sum(usage.skills, (k) => k.startsWith(`${source.name}:`)) +
				sum(usage.agents, (k) => k.startsWith(`${source.name}:`)) +
				sum(usage.tools, toolFrom)
			);
		case "mcp":
		case "connector":
			return sum(usage.tools, toolFrom);
		case "standalone": {
			const names = new Set(items.map((i) => i.name));
			return (
				sum(usage.skills, (k) => names.has(k)) +
				sum(usage.agents, (k) => names.has(k))
			);
		}
		default:
			return null;
	}
}

/**
 * enabledPlugins keys switched on in a project's .claude/settings.json or settings.local.json.
 * Those scopes win over ~/.claude/settings.json, so turning a plugin off there wouldn't help.
 */
export function projectEnabledPlugins(cwd: string | null): Map<string, string> {
	const out = new Map<string, string>();
	if (!cwd) return out;
	for (const name of ["settings.json", "settings.local.json"]) {
		const file = path.join(cwd, ".claude", name);
		const j = readJson(file);
		if (isObj(j) && isObj(j.enabledPlugins))
			for (const [k, v] of Object.entries(j.enabledPlugins))
				if (v === true) out.set(k, file);
	}
	return out;
}

function fixFor(
	source: Source,
	items: ContextItem[],
	config: ClaudeConfig,
	usage: UsageCounts,
	projectPlugins: Map<string, string>,
): Fix | null {
	switch (source.kind) {
		case "plugin": {
			const p = config.plugins.find((x) => x.name === source.name);
			const project = p ? projectPlugins.get(p.key) : undefined;
			if (p && project)
				return {
					kind: "manual",
					how: `It is switched on in ${project}, which wins over ~/.claude/settings.json: set "${p.key}" to false there, or disable it in /plugin.`,
				};
			if (p?.enabledInUserSettings === true)
				return { kind: "disable-plugin", key: p.key };
			return {
				kind: "manual",
				how: p
					? `Disable it in /plugin (it isn't switched on in ~/.claude/settings.json, so cctab can't turn it off there).`
					: "It isn't installed through ~/.claude/settings.json (your organization or Claude Code provides it).",
			};
		}
		case "mcp":
			return {
				kind: "manual",
				how: config.configuredMcpServers.has(source.name)
					? `Run /mcp in Claude Code and disable "${source.name}" (per project), or remove it: claude mcp remove ${source.name}`
					: `Run /mcp in Claude Code and disable "${source.name}" (per project). You didn't configure it yourself: an app or extension adds it.`,
			};
		case "connector":
			return {
				kind: "manual",
				how: `Run /mcp and disable "${source.name}" for a project, or set "disableClaudeAiConnectors": true in settings.json to turn off all claude.ai connectors.`,
			};
		case "standalone": {
			// Only the skills you didn't use; skillOverrides can't hide agents.
			const unused = items
				.filter((i) => i.kind === "skill" && !(usage.skills.get(i.name) ?? 0))
				.map((i) => i.name)
				.filter((n) => config.skillOverrides[n] !== "off");
			return unused.length > 0 ? { kind: "skills-off", skills: unused } : null;
		}
		default:
			return null;
	}
}

export interface DoctorInput {
	profile: StartupProfile;
	config: ClaudeConfig;
	usage: UsageCounts;
	days: number;
}

/** Thresholds: a source worth mentioning costs at least this many tokens per session. */
export const MIN_TOKENS = 300;
export const RARE_USES = 2;

export function buildReport({
	profile,
	config,
	usage,
	days,
}: DoctorInput): DoctorReport {
	const items = resolveSources(profile, config);
	const plugins = config.plugins.map((p) => p.name);
	const projectPlugins = projectEnabledPlugins(profile.cwd);
	const groups = new Map<string, { source: Source; items: ContextItem[] }>();
	for (const i of items) {
		const k = sourceKey(i.source);
		const g = groups.get(k);
		if (g) g.items.push(i);
		else groups.set(k, { source: i.source, items: [i] });
	}
	const sources: SourceReport[] = [...groups.values()].map(
		({ source, items: its }) => {
			const counts: Partial<Record<ItemKind, number>> = {};
			for (const i of its) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
			return {
				source,
				tokens: Math.round(
					its.reduce((n, i) => n + i.chars, 0) / CHARS_PER_TOKEN,
				),
				items: counts,
				uses: usesOf(source, its, usage, plugins),
				fix: fixFor(source, its, config, usage, projectPlugins),
				unusedTokens:
					source.kind === "standalone"
						? Math.round(
								its
									.filter(
										(i) =>
											i.kind === "skill" && !(usage.skills.get(i.name) ?? 0),
									)
									.reduce((n, i) => n + i.chars, 0) / CHARS_PER_TOKEN,
							)
						: null,
			};
		},
	);
	sources.sort((a, b) => b.tokens - a.tokens);
	const suggestions: Suggestion[] = [];
	for (const s of sources) {
		if (s.source.kind === "standalone") {
			// Suggest the unused ones together, by what they cost.
			if (s.fix?.kind === "skills-off" && (s.unusedTokens ?? 0) >= MIN_TOKENS)
				suggestions.push({
					source: s.source,
					tokens: s.unusedTokens ?? 0,
					uses: 0,
					reason: "unused",
					fix: s.fix,
				});
			continue;
		}
		if (s.uses === null || !s.fix || s.tokens < MIN_TOKENS) continue;
		if (s.uses === 0)
			suggestions.push({
				source: s.source,
				tokens: s.tokens,
				uses: 0,
				reason: "unused",
				fix: s.fix,
			});
		else if (s.uses <= RARE_USES && s.tokens >= 3 * MIN_TOKENS)
			suggestions.push({
				source: s.source,
				tokens: s.tokens,
				uses: s.uses,
				reason: "rarely-used",
				fix: s.fix,
			});
	}
	suggestions.sort((a, b) => b.tokens - a.tokens);
	return {
		session: { id: profile.sessionId, cwd: profile.cwd, ts: profile.ts },
		baselineTokens: profile.baselineTokens ?? 0,
		measuredTokens: sources.reduce((n, s) => n + s.tokens, 0),
		sources,
		suggestions,
		window: { from: usage.from, to: usage.to, days, sessions: usage.sessions },
	};
}

/** @imports in memory files that point at missing files. Only path-like references are checked. */
export function brokenImports(
	memoryFiles: string[],
): { file: string; ref: string }[] {
	const out: { file: string; ref: string }[] = [];
	for (const file of memoryFiles) {
		let text: string;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		// Imports aren't evaluated inside code: drop fenced blocks and inline code first.
		const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
		for (const m of prose.matchAll(
			/(?:^|\s)@((?:~\/|\.{1,2}\/|\/|[A-Za-z]:[\\/])?[^\s@`]+)/g,
		)) {
			// "See @docs/a.md." — the sentence's punctuation isn't part of the path.
			const ref = (m[1] ?? "").replace(/[.,;:!?)\]]+$/, "");
			const pathLike =
				/^(~\/|\.{1,2}\/|\/|[A-Za-z]:[\\/])/.test(ref) ||
				/\.(md|txt|json|ya?ml)$/i.test(ref);
			if (!pathLike) continue;
			const resolved = ref.startsWith("~/")
				? path.join(os.homedir(), ref.slice(2))
				: path.isAbsolute(ref)
					? ref
					: path.resolve(path.dirname(file), ref);
			if (!fs.existsSync(resolved)) out.push({ file, ref });
		}
	}
	return out;
}
