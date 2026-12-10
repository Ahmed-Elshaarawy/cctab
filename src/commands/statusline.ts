import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { resolveClaudeDir } from "../core/paths.js";
import type { StatusData } from "../statusline/data.js";
import { startRefresh } from "../statusline/refresh.js";
import { runStatusline } from "../statusline/run.js";
import {
	backupSettings,
	isCctabStatusLine,
	isEphemeralInstall,
	readSettings,
	SettingsError,
	serialize,
	statusLineCommand,
	statusLineDiff,
	withStatusLine,
	writeSettings,
} from "../statusline/settings.js";
import { renderStatusline } from "../statusline/themes.js";
import { c } from "../utils/colors.js";
import {
	readConfig,
	THEMES,
	type ThemeName,
	writeConfig,
} from "../utils/config.js";
import { UserError } from "./shared.js";

interface InstallOptions {
	settings?: string;
	claudeDir?: string;
	theme?: string;
	yes?: boolean;
	force?: boolean;
	useNpx?: boolean;
}

export function registerStatusline(program: Command): void {
	const cmd = program
		.command("statusline")
		// Options after a subcommand name belong to the subcommand (e.g. `install --theme`).
		.enablePositionalOptions()
		.description(
			"Print the statusline (Claude Code runs this); install, uninstall, or preview it",
		)
		.option("-t, --theme <name>", `theme: ${THEMES.join(" | ")}`)
		.addHelpText(
			"after",
			`
Examples:
  $ cctab statusline install              add cctab to Claude Code (asks before writing)
  $ cctab statusline preview              see every theme with sample data
  $ cctab statusline install --theme emoji
  $ cctab statusline uninstall            remove it, restoring your previous statusline
  $ echo '{"model":{"display_name":"Opus"}}' | cctab statusline   test by hand

Segments and theme live in the config file: run \`cctab config\`.`,
		)
		.action(async () => {
			process.stdout.write(`${await runStatusline(process.argv.slice(3))}\n`);
		});

	const settingsOptions = (sub: Command) =>
		sub
			.option(
				"--settings <path>",
				"settings file to edit (default: <claude dir>/settings.json)",
			)
			.option(
				"--claude-dir <path>",
				"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
			)
			.option("-y, --yes", "don't ask for confirmation");

	settingsOptions(cmd.command("install"))
		.description(
			"Add cctab to Claude Code's statusline (backs up settings.json, shows the diff, asks first)",
		)
		.option(
			"-t, --theme <name>",
			`theme to use: ${THEMES.join(" | ")} (saved in cctab's config)`,
		)
		.option(
			"--use-npx",
			"run through npx instead of a local install (slower, always latest)",
		)
		.addHelpText(
			"after",
			`
Only the "statusLine" key of settings.json changes. A statusline you already
had is saved and restored by \`cctab statusline uninstall\`.

Examples:
  $ cctab statusline install
  $ cctab statusline install --theme powerline
  $ cctab statusline install --settings .claude/settings.json   per-project`,
		)
		.action(async (opts: InstallOptions) => {
			await install(opts);
		});

	settingsOptions(cmd.command("uninstall"))
		.description(
			"Remove cctab from Claude Code's statusline and restore the previous one",
		)
		.option("--force", "remove the statusline even if cctab did not install it")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab statusline uninstall
  $ cctab statusline uninstall --yes`,
		)
		.action(async (opts: InstallOptions) => {
			await uninstall(opts);
		});

	cmd
		.command("preview")
		.description("Render every theme with sample data")
		.action(() => {
			process.stdout.write(
				`${renderPreview(!process.env.NO_COLOR && process.stdout.isTTY !== false)}\n`,
			);
		});
}

// ── install / uninstall ────────────────────────────────────────────────────

const settingsPathFor = (opts: InstallOptions) =>
	path.resolve(
		opts.settings ??
			path.join(resolveClaudeDir(opts.claudeDir), "settings.json"),
	);

/** dist/statusline.js next to the running bundle. */
export const bundledStatuslineScript = () =>
	fileURLToPath(new URL("./statusline.js", import.meta.url));

export interface InstallPlan {
	file: string;
	before: unknown;
	after: unknown;
	content: string;
	exists: boolean;
}

export function planInstall(file: string, command: string): InstallPlan {
	const current = readSettings(file);
	const before = current.settings.statusLine;
	const after = { type: "command", command, padding: 0 };
	const next = withStatusLine(current.settings, after);
	return {
		file,
		before,
		after,
		exists: current.exists,
		content: serialize(current, next),
	};
}

export function planUninstall(file: string, restore: unknown): InstallPlan {
	const current = readSettings(file);
	const before = current.settings.statusLine;
	const next = withStatusLine(current.settings, restore);
	return {
		file,
		before,
		after: restore,
		exists: current.exists,
		content: serialize(current, next),
	};
}

async function confirm(
	question: string,
	opts: InstallOptions,
): Promise<boolean> {
	if (opts.yes) return true;
	if (!process.stdin.isTTY) {
		throw new UserError(
			"No terminal to ask for confirmation. Re-run with --yes to apply the change.",
		);
	}
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	try {
		const answer = (await rl.question(`${question} ${c.dim("[y/N]")} `))
			.trim()
			.toLowerCase();
		return answer === "y" || answer === "yes";
	} finally {
		rl.close();
	}
}

function printDiff(plan: InstallPlan): void {
	process.stdout.write(
		`\n${c.bold(plan.file)}${plan.exists ? "" : c.dim(" (will be created)")}\n`,
	);
	for (const line of statusLineDiff(plan.before, plan.after)) {
		process.stdout.write(
			`${line.startsWith("-") ? c.red(line) : c.green(line)}\n`,
		);
	}
	process.stdout.write(
		c.dim("All other settings stay exactly as they are.\n\n"),
	);
}

function apply(plan: InstallPlan): string | null {
	const backup = backupSettings(plan.file);
	fs.mkdirSync(path.dirname(plan.file), { recursive: true });
	writeSettings(plan.file, plan.content);
	return backup;
}

async function install(opts: InstallOptions): Promise<void> {
	const theme = opts.theme as ThemeName | undefined;
	if (theme && !(THEMES as readonly string[]).includes(theme)) {
		throw new UserError(
			`Unknown theme "${theme}". Choose one of: ${THEMES.join(", ")}`,
		);
	}
	const script = bundledStatuslineScript();
	let command: string;
	if (opts.useNpx) {
		command = "npx -y cctab@latest statusline";
	} else if (isEphemeralInstall(script)) {
		throw new UserError(
			"cctab is running from a temporary npx cache, which gets cleaned up.\n" +
				"For a fast, stable statusline install it first:\n\n" +
				"  npm install -g cctab\n  cctab statusline install\n\n" +
				"Or keep using npx (slower on every refresh): npx cctab statusline install --use-npx",
		);
	} else {
		command = statusLineCommand(script);
	}

	const file = settingsPathFor(opts);
	let plan: InstallPlan;
	try {
		plan = planInstall(file, command);
	} catch (err) {
		if (err instanceof SettingsError) throw new UserError(err.message);
		throw err;
	}

	const config = readConfig();
	const replacingOther =
		plan.before !== undefined &&
		!isCctabStatusLine(plan.before, config.statusline.installedCommand);
	if (JSON.stringify(plan.before) === JSON.stringify(plan.after)) {
		if (theme) saveTheme(theme);
		process.stdout.write(
			`${c.green("✓")} cctab is already your statusline.${theme ? ` Theme set to ${theme}.` : ""}\n`,
		);
		return;
	}
	if (replacingOther) {
		process.stdout.write(
			`${c.yellow("!")} You already have a statusline that cctab didn't install. It will be saved and restored by \`cctab statusline uninstall\`.\n`,
		);
	}

	printDiff(plan);
	if (!(await confirm("Apply this change?", opts))) {
		process.stdout.write("Nothing changed.\n");
		return;
	}
	const backup = apply(plan);
	if (replacingOther) config.statusline.previousStatusLine = plan.before;
	if (theme) config.statusline.theme = theme;
	config.statusline.installedCommand = command;
	writeConfig(config);
	startRefresh({ kind: "full" }, resolveClaudeDir(opts.claudeDir), 0);

	process.stdout.write(
		`${c.green("✓")} Installed. Claude Code shows it on its next update, no restart needed.\n`,
	);
	if (backup) process.stdout.write(c.dim(`  Backup: ${backup}\n`));
	process.stdout.write(
		c.dim(
			"  Try other looks: cctab statusline preview · settings: cctab config\n",
		),
	);
}

function saveTheme(theme: ThemeName): void {
	const config = readConfig();
	config.statusline.theme = theme;
	writeConfig(config);
}

async function uninstall(opts: InstallOptions): Promise<void> {
	const file = settingsPathFor(opts);
	const config = readConfig();
	let plan: InstallPlan;
	try {
		plan = planUninstall(file, config.statusline.previousStatusLine);
	} catch (err) {
		if (err instanceof SettingsError) throw new UserError(err.message);
		throw err;
	}
	if (plan.before === undefined || !plan.exists) {
		process.stdout.write("No statusline is configured; nothing to do.\n");
		return;
	}
	if (
		!isCctabStatusLine(plan.before, config.statusline.installedCommand) &&
		!opts.force
	) {
		throw new UserError(
			"The configured statusline was not installed by cctab. Use --force to remove it anyway.",
		);
	}
	printDiff(plan);
	if (
		!(await confirm(
			plan.after === undefined
				? "Remove the statusline?"
				: "Restore your previous statusline?",
			opts,
		))
	) {
		process.stdout.write("Nothing changed.\n");
		return;
	}
	const backup = apply(plan);
	delete config.statusline.previousStatusLine;
	delete config.statusline.installedCommand;
	writeConfig(config);
	process.stdout.write(`${c.green("✓")} Uninstalled.\n`);
	if (backup) process.stdout.write(c.dim(`  Backup: ${backup}\n`));
}

// ── preview ────────────────────────────────────────────────────────────────

export const SAMPLE: StatusData = {
	model: "Opus 5.5",
	sessionCost: 1.84,
	todayCost: 23.47,
	contextPct: 42,
	branch: "main",
	rateLimitPct: 31,
	weekLimitPct: 12,
};

const SAMPLE_HOT: StatusData = {
	...SAMPLE,
	sessionCost: 12.9,
	todayCost: 61.02,
	contextPct: 87,
	rateLimitPct: 92,
	weekLimitPct: 64,
};

export function renderPreview(color: boolean): string {
	const config = readConfig();
	const lines: string[] = [];
	for (const theme of THEMES) {
		const opts = {
			theme,
			segments: config.statusline.segments,
			color,
			dailyBudget: 50,
		};
		const name =
			theme === config.statusline.theme
				? `${theme} ${c.green("(current)")}`
				: theme;
		lines.push(c.bold(name));
		lines.push(`  ${renderStatusline(SAMPLE, opts)}`);
		lines.push(`  ${renderStatusline(SAMPLE_HOT, opts)}`);
		lines.push("");
	}
	lines.push(
		c.dim(
			"Second line of each: high context, rate limit, and over a $50 daily budget.",
		),
	);
	lines.push(c.dim("powerline needs a Nerd Font or Powerline-patched font."));
	lines.push(
		c.dim(
			"Switch: cctab statusline install --theme <name>  (or edit `cctab config`)",
		),
	);
	return lines.join("\n");
}
