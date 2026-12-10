// The command Claude Code runs on every update. Rules: fast, read-only, never throws.
import { defaultDbPath, openDbReadOnly } from "../core/db.js";
import { claudeDirFromTranscript, resolveClaudeDir } from "../core/paths.js";
import { readConfig, THEMES, type ThemeName } from "../utils/config.js";
import { gather, modelName, parseInput, type StatusInput } from "./data.js";
import { planRefresh, startRefresh } from "./refresh.js";
import { renderStatusline } from "./themes.js";

const STDIN_TIMEOUT_MS = 500;

// CCTAB_TIMING=1: per-phase timings on stderr.
const marks: [string, number][] = [];
const mark = (name: string) => {
	if (process.env.CCTAB_TIMING) marks.push([name, performance.now()]);
};

function readStdin(): Promise<string> {
	if (process.stdin.isTTY) return Promise.resolve("");
	return new Promise((resolve) => {
		let data = "";
		const done = () => {
			clearTimeout(timer);
			resolve(data);
		};
		const timer = setTimeout(done, STDIN_TIMEOUT_MS);
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk: string) => {
			data += chunk;
		});
		process.stdin.on("end", done);
		process.stdin.on("error", done);
	});
}

function themeFromArgs(argv: string[]): ThemeName | undefined {
	const i = argv.indexOf("--theme");
	const v =
		i >= 0
			? argv[i + 1]
			: argv.find((a) => a.startsWith("--theme="))?.slice("--theme=".length);
	return v && (THEMES as readonly string[]).includes(v)
		? (v as ThemeName)
		: undefined;
}

/** Statusline width per the docs: COLUMNS minus 4 for Claude Code's own padding. */
function availableWidth(): number | undefined {
	const cols = Number(process.env.COLUMNS);
	return Number.isFinite(cols) && cols > 10 ? cols - 4 : undefined;
}

export async function runStatusline(
	argv: string[] = process.argv.slice(2),
): Promise<string> {
	let input: StatusInput = {};
	try {
		mark("start");
		input = parseInput(await readStdin());
		mark("stdin");
		const config = readConfig();
		mark("config");
		const claudeDir =
			claudeDirFromTranscript(input.transcript_path) ?? resolveClaudeDir();
		const db = openDbReadOnly(defaultDbPath(claudeDir));
		mark("open db");
		try {
			const data = gather(input, db);
			mark("gather");
			const plan = planRefresh(db, input.transcript_path);
			mark("plan");
			startRefresh(plan, claudeDir);
			mark(`refresh:${plan.kind}`);
			return renderStatusline(data, {
				theme: themeFromArgs(argv) ?? config.statusline.theme,
				segments: config.statusline.segments,
				color: !process.env.NO_COLOR,
				width: availableWidth(),
				dailyBudget: config.statusline.dailyBudget,
			});
		} finally {
			db?.close();
		}
	} catch {
		// Minimal fallback: never show an error in the user's statusline.
		const cost = input.cost?.total_cost_usd;
		return [
			modelName(input) ?? "cctab",
			typeof cost === "number" ? `$${cost.toFixed(2)}` : null,
		]
			.filter(Boolean)
			.join(" · ");
	}
}

export async function main(): Promise<void> {
	const t0 = performance.now();
	const line = await runStatusline();
	process.stdout.write(`${line}\n`);
	if (process.env.CCTAB_TIMING) process.stderr.write(timing(t0));
}

function timing(t0: number): string {
	return `cctab statusline: ${(performance.now() - t0).toFixed(1)} ms in our code, ${performance.now().toFixed(1)} ms since process start\n  ${marks.map(([n, t], i) => `${n} ${(t - (marks[i - 1]?.[1] ?? t0)).toFixed(1)}`).join(" · ")}\n`;
}
