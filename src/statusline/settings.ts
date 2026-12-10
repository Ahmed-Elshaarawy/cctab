// Safe edits to Claude Code's settings.json: only the "statusLine" key is ever touched.
import fs from "node:fs";

export type Settings = Record<string, unknown>;

export interface SettingsFile {
	exists: boolean;
	settings: Settings;
	/** Indentation of the original file, preserved on write. */
	indent: string;
	trailingNewline: boolean;
}

export class SettingsError extends Error {}

export function readSettings(file: string): SettingsFile {
	if (!fs.existsSync(file))
		return { exists: false, settings: {}, indent: "  ", trailingNewline: true };
	const text = fs.readFileSync(file, "utf8");
	let parsed: unknown;
	try {
		parsed = text.trim() ? JSON.parse(text) : {};
	} catch (err) {
		throw new SettingsError(
			`${file} is not valid JSON (${(err as Error).message}). Fix it first; cctab will not overwrite it.`,
		);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new SettingsError(
			`${file} does not contain a JSON object; cctab will not overwrite it.`,
		);
	}
	const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
	return {
		exists: true,
		settings: parsed as Settings,
		indent,
		trailingNewline: text.endsWith("\n"),
	};
}

/** Returns new settings with statusLine set (or removed when value is undefined). Other keys keep their order. */
export function withStatusLine(settings: Settings, value: unknown): Settings {
	const next: Settings = {};
	let placed = false;
	for (const [k, v] of Object.entries(settings)) {
		if (k === "statusLine") {
			if (value !== undefined) next[k] = value;
			placed = true;
		} else {
			next[k] = v;
		}
	}
	if (!placed && value !== undefined) next.statusLine = value;
	return next;
}

export function serialize(file: SettingsFile, settings: Settings): string {
	return (
		JSON.stringify(settings, null, file.indent) +
		(file.trailingNewline ? "\n" : "")
	);
}

/** Copies the current file next to itself. Returns the backup path, or null if there was no file. */
export function backupSettings(file: string, now = new Date()): string | null {
	if (!fs.existsSync(file)) return null;
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const backup = `${file}.cctab-backup-${stamp}`;
	fs.copyFileSync(file, backup);
	return backup;
}

/** Atomic write: a crash can never leave a half-written settings.json. */
export function writeSettings(file: string, content: string): void {
	const tmp = `${file}.cctab-${process.pid}.tmp`;
	fs.writeFileSync(tmp, content);
	fs.renameSync(tmp, file);
}

/** True when a statusLine value was written by cctab. */
export function isCctabStatusLine(
	value: unknown,
	installedCommand?: string,
): boolean {
	const cmd = (value as { command?: unknown } | null)?.command;
	if (typeof cmd !== "string") return false;
	return cmd === installedCommand || /cctab/i.test(cmd);
}

/** Builds the command Claude Code will run. Forward slashes: Git Bash on Windows eats backslashes. */
export function statusLineCommand(scriptPath: string): string {
	return `node "${scriptPath.replace(/\\/g, "/")}"`;
}

/** npx / pnpm dlx caches are temporary: a statusline pointing there breaks when the cache is cleaned. */
export function isEphemeralInstall(scriptPath: string): boolean {
	return /[\\/](_npx|dlx[^\\/]*|\.pnpm-store)[\\/]/i.test(scriptPath);
}

/** A unified-diff-style view of the statusLine change. */
export function statusLineDiff(
	before: unknown,
	after: unknown,
	indent = "  ",
): string[] {
	const show = (v: unknown) =>
		v === undefined
			? []
			: `"statusLine": ${JSON.stringify(v, null, indent)}`
					.split("\n")
					.map((l) => l);
	const a = show(before);
	const b = show(after);
	return [...a.map((l) => `- ${l}`), ...b.map((l) => `+ ${l}`)];
}
