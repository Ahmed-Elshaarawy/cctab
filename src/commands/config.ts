import fs from "node:fs";
import type { Command } from "commander";
import { c } from "../utils/colors.js";
import {
	configPath,
	ensureConfig,
	readConfig,
	SEGMENTS,
	THEMES,
} from "../utils/config.js";

export function registerConfig(program: Command): void {
	program
		.command("config")
		.description("Show the config file path and current values")
		.option("--json", "print only the effective config as JSON")
		.addHelpText(
			"after",
			`
Edit the file to change:
  planMonthlyUSD  what your Claude plan costs per month (e.g. 200), or null:
                  \`cctab usage\` then compares this month's API-equivalent value to it
  theme        ${THEMES.join(" | ")}
  segments     ${SEGMENTS.join(", ")} (true/false each)
  dailyBudget  number in USD, or null: today's cost turns yellow at 80%, red above

Example:
  $ cctab config
  $ cctab statusline preview      compare themes before choosing`,
		)
		.action((opts: { json?: boolean }) => {
			const file = configPath();
			const created = ensureConfig(file);
			const config = readConfig(file);
			const { previousStatusLine: _omit, ...shown } = config.statusline;
			const json = JSON.stringify(
				{ planMonthlyUSD: config.planMonthlyUSD, statusline: shown },
				null,
				2,
			);
			if (opts.json) {
				process.stdout.write(`${json}\n`);
				return;
			}
			let raw: unknown;
			try {
				raw = JSON.parse(fs.readFileSync(file, "utf8"));
			} catch {
				raw = undefined;
			}
			process.stdout.write(
				`${c.bold("Config file:")} ${file}${created ? c.green(" (created with defaults)") : ""}\n`,
			);
			if (raw === undefined)
				process.stdout.write(
					c.yellow("The file is not valid JSON; defaults are in effect.\n"),
				);
			process.stdout.write(`\n${json}\n`);
		});
}
