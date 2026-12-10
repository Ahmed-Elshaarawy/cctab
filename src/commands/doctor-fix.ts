// `cctab doctor --fix` / `--undo`: the only settings doctor changes are documented ones in
// <claudeDir>/settings.json: enabledPlugins["name@market"] = false and skillOverrides[name] = "off".
// Each run is backed up and journaled, so --undo restores exactly the keys it changed.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import type { Fix, Suggestion } from "../core/doctor.js";
import { configDir } from "../core/paths.js";
import {
	backupSettings,
	readSettings,
	type Settings,
	SettingsError,
	serialize,
	writeSettings,
} from "../statusline/settings.js";
import { c as pc } from "../utils/colors.js";
import { UserError } from "./shared.js";

/** One key under a top-level object of settings.json: enabledPlugins[key] or skillOverrides[key]. */
export interface Change {
	section: "enabledPlugins" | "skillOverrides";
	key: string;
	/** undefined = the key wasn't there. */
	before: unknown;
	after: unknown;
	/** The section (enabledPlugins / skillOverrides) didn't exist: undo removes it again if empty. */
	createdSection?: boolean;
}

export interface FixGroup {
	title: string;
	tokens: number;
	changes: Change[];
}

interface Journal {
	runs: {
		at: string;
		file: string;
		backup: string | null;
		changes: Change[];
	}[];
}

const journalPath = () => path.join(configDir(), "doctor-undo.json");

function readJournal(): Journal {
	try {
		const j = JSON.parse(fs.readFileSync(journalPath(), "utf8")) as Journal;
		return Array.isArray(j?.runs) ? j : { runs: [] };
	} catch {
		return { runs: [] };
	}
}

function writeJournal(j: Journal): void {
	fs.mkdirSync(configDir(), { recursive: true });
	fs.writeFileSync(journalPath(), `${JSON.stringify(j, null, 2)}\n`);
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const current = (s: Settings, c: Pick<Change, "section" | "key">): unknown => {
	const sec = s[c.section];
	return isObj(sec) ? sec[c.key] : undefined;
};

/** The settings.json changes behind the applicable suggestions (manual ones are left out). */
export function planFixes(
	suggestions: Suggestion[],
	settings: Settings,
): FixGroup[] {
	const groups: FixGroup[] = [];
	const created = (section: Change["section"]) =>
		isObj(settings[section]) ? {} : { createdSection: true };
	const make = (fix: Fix): Change[] => {
		if (fix.kind === "disable-plugin") {
			const c = { section: "enabledPlugins" as const, key: fix.key };
			return [
				{
					...c,
					before: current(settings, c),
					after: false,
					...created(c.section),
				},
			];
		}
		if (fix.kind === "skills-off")
			return fix.skills.map((skill) => {
				const c = { section: "skillOverrides" as const, key: skill };
				return {
					...c,
					before: current(settings, c),
					after: "off",
					...created(c.section),
				};
			});
		return [];
	};
	for (const s of suggestions) {
		const changes = make(s.fix).filter((c) => c.before !== c.after);
		if (changes.length === 0) continue;
		const title =
			s.fix.kind === "disable-plugin"
				? `Disable plugin ${s.source.name}`
				: `Hide ${changes.length} unused skill${changes.length === 1 ? "" : "s"} of yours`;
		groups.push({ title, tokens: s.tokens, changes });
	}
	return groups;
}

/** New settings with the changes applied. Other keys and their order stay as they were. */
export function applyChanges(
	settings: Settings,
	changes: Change[],
	direction: "after" | "before" = "after",
): Settings {
	const next: Settings = { ...settings };
	for (const c of changes) {
		const sec = isObj(next[c.section])
			? { ...(next[c.section] as Record<string, unknown>) }
			: {};
		const value = c[direction];
		if (value === undefined) delete sec[c.key];
		else sec[c.key] = value;
		// Undo removes a section that --fix created, once it is empty again.
		if (
			direction === "before" &&
			c.createdSection &&
			Object.keys(sec).length === 0
		)
			delete next[c.section];
		else next[c.section] = sec;
	}
	return next;
}

const show = (v: unknown) =>
	v === undefined ? "(not set)" : JSON.stringify(v);

export function changeLines(changes: Change[]): string[] {
	return changes.map(
		(c) => `    ${c.section}["${c.key}"]: ${show(c.before)} → ${show(c.after)}`,
	);
}

export async function ask(question: string): Promise<boolean> {
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	try {
		const a = (await rl.question(`${question} ${pc.dim("[y/N]")} `))
			.trim()
			.toLowerCase();
		return a === "y" || a === "yes";
	} finally {
		rl.close();
	}
}

function load(file: string) {
	try {
		return readSettings(file);
	} catch (err) {
		if (err instanceof SettingsError) throw new UserError(err.message);
		throw err;
	}
}

/** Asks per group (or takes all with yes), then writes once: backup, atomic write, journal. */
export async function runFix(
	claudeDir: string,
	suggestions: Suggestion[],
	opts: {
		yes?: boolean;
		out?: (s: string) => void;
		confirm?: (q: string) => Promise<boolean>;
	},
): Promise<Change[]> {
	const out = opts.out ?? ((s: string) => process.stdout.write(s));
	const file = path.join(claudeDir, "settings.json");
	const settingsFile = load(file);
	const groups = planFixes(suggestions, settingsFile.settings);
	if (groups.length === 0) {
		out(
			"Nothing cctab can change for you: the remaining suggestions need /mcp or /plugin in Claude Code.\n",
		);
		return [];
	}
	if (!opts.yes && !opts.confirm && !process.stdin.isTTY)
		throw new UserError(
			"No terminal to ask for confirmation. Re-run with --yes to apply every change.",
		);
	const confirm = opts.confirm ?? ask;
	out(`Changes to ${file}:\n`);
	const chosen: Change[] = [];
	for (const g of groups) {
		out(
			`\n  ${pc.bold(g.title)} ${pc.dim(`(≈${g.tokens} tokens per session)`)}\n${changeLines(g.changes).join("\n")}\n`,
		);
		if (opts.yes || (await confirm("  Apply?"))) chosen.push(...g.changes);
	}
	if (chosen.length === 0) {
		out("\nNothing changed.\n");
		return [];
	}
	const fresh = load(file); // re-read: Claude Code may have written it while we asked
	const next = applyChanges(fresh.settings, chosen);
	const backup = backupSettings(file);
	writeSettings(file, serialize(fresh, next));
	const journal = readJournal();
	journal.runs.push({
		at: new Date().toISOString(),
		file,
		backup,
		changes: chosen,
	});
	writeJournal(journal);
	out(
		`\n${pc.green("✓")} Changed ${chosen.length} setting${chosen.length === 1 ? "" : "s"}. New Claude Code sessions pick this up (or run /reload-plugins).\n`,
	);
	if (backup) out(pc.dim(`  Backup: ${backup}\n`));
	out(pc.dim("  Undo: cctab doctor --undo\n"));
	return chosen;
}

/** Reverts the last --fix run, key by key. Keys changed since then are left alone. */
export function runUndo(
	out: (s: string) => void = (s) => process.stdout.write(s),
): Change[] {
	const journal = readJournal();
	const run = journal.runs.at(-1);
	if (!run) {
		out("Nothing to undo: cctab doctor --fix hasn't changed anything.\n");
		return [];
	}
	const file = load(run.file);
	const undoable: Change[] = [];
	const skipped: Change[] = [];
	for (const c of run.changes) {
		const now = current(file.settings, c);
		if (JSON.stringify(now) === JSON.stringify(c.after)) undoable.push(c);
		else skipped.push(c);
	}
	if (undoable.length > 0) {
		const next = applyChanges(file.settings, undoable, "before");
		backupSettings(run.file);
		writeSettings(run.file, serialize(file, next));
	}
	journal.runs.pop();
	writeJournal(journal);
	out(
		`${pc.green("✓")} Restored ${undoable.length} setting${undoable.length === 1 ? "" : "s"} in ${run.file}.\n`,
	);
	for (const c of skipped)
		out(
			pc.yellow(
				`  Left ${c.section}["${c.key}"] alone: it was changed after cctab set it.\n`,
			),
		);
	return undoable;
}
