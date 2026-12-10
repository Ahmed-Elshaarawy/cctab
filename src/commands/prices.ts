import type { Command } from "commander";
import {
	checkPrices,
	type PriceCheck,
	type PriceStatus,
} from "../core/price-check.js";
import { defaultPricing } from "../core/pricing.js";
import { c as pc } from "../utils/colors.js";
import { formatCost } from "../utils/format.js";
import { type Column, renderTable } from "../utils/table.js";
import { loadIndex, outputWidth } from "./shared.js";

interface PricesOptions {
	claudeDir?: string;
	json?: boolean;
	verbose?: boolean;
}

export function registerPrices(program: Command): void {
	program
		.command("prices")
		.description(
			"Check pricing.json against Claude Code's own cost figures on this machine",
		)
		.option("--json", "machine-readable output")
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--verbose", "show index details on stderr")
		.addHelpText(
			"after",
			`
Claude Code records, per session and model, its token counts and the cost it
computed. cctab prices those tokens with pricing.json and compares:

  verified     same cost as Claude Code
  consistent   within what long-context tiers or fast mode can explain
  too low      Claude Code charged more: a price in pricing.json is too low
  too high     Claude Code charged less: a price in pricing.json is too high
  no price     the model is missing from pricing.json (cost shows "unknown")
  unchecked    no Claude Code totals for this model yet

Exits with code 1 when a price is off, so it works in scripts.

Example:
  $ cctab prices`,
		)
		.action(async (opts: PricesOptions) => {
			const { output, ok } = await runPrices(opts);
			process.stdout.write(`${output}\n`);
			if (!ok) process.exitCode = 1;
		});
}

const LABEL: Record<PriceStatus, string> = {
	verified: "✓ verified",
	consistent: "✓ consistent",
	"too-low": "✗ too low",
	"too-high": "✗ too high",
	"no-price": "? no price",
	unchecked: "· unchecked",
};

const paint = (s: PriceStatus, text: string) =>
	s === "verified" || s === "consistent"
		? pc.green(text)
		: s === "too-low" || s === "too-high"
			? pc.red(text)
			: s === "no-price"
				? pc.yellow(text)
				: pc.dim(text);

export async function runPrices(
	opts: PricesOptions,
	width = outputWidth(),
): Promise<{ output: string; ok: boolean }> {
	const { db } = await loadIndex({
		claudeDir: opts.claudeDir,
		verbose: opts.verbose,
		quiet: opts.json,
	});
	let checks: PriceCheck[];
	try {
		checks = checkPrices(db);
	} finally {
		db.close();
	}
	const ok = !checks.some(
		(c) => c.status === "too-low" || c.status === "too-high",
	);
	if (opts.json) {
		return {
			ok,
			output: JSON.stringify(
				{ pricingUpdated: defaultPricing().updated, models: checks },
				null,
				2,
			),
		};
	}
	if (checks.length === 0)
		return { ok, output: "No Claude Code usage found yet." };

	const columns: Column[] = [
		{ header: "Model", priority: 0, maxWidth: 32 },
		{ header: "Status", priority: 0 },
		{ header: "Claude Code", align: "right", priority: 1 },
		{ header: "pricing.json", align: "right", priority: 1 },
		{ header: "Sessions", align: "right", priority: 3 },
		{ header: "Responses", align: "right", priority: 2 },
	];
	const money = (n: number | null) => (n === null ? "-" : formatCost(n));
	const rows = checks.map((c) => [
		c.model,
		paint(c.status, LABEL[c.status]),
		money(c.reportedCost),
		c.status === "consistent" && c.computedCost !== null && c.maxCost !== null
			? `${formatCost(c.computedCost)}–${formatCost(c.maxCost)}`
			: money(c.computedCost),
		String(c.sessions),
		String(c.responses),
	]);
	const notes = [
		`pricing.json updated ${defaultPricing().updated}. Costs are Claude Code's token counts priced both ways.`,
	];
	if (!ok)
		notes.push(
			"Fix the rates in pricing.json (USD per million tokens) and open a pull request, please.",
		);
	if (checks.some((c) => c.status === "no-price"))
		notes.push(
			'Models without a price show tokens but cost "unknown" in reports.',
		);
	return {
		ok,
		output: `${renderTable(columns, rows, { width, style: { header: pc.bold, dim: pc.dim, bold: pc.bold } })}\n${notes.map((n) => pc.dim(n)).join("\n")}`,
	};
}
