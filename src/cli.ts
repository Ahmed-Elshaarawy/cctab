import { Command, CommanderError } from "commander";
import pkg from "../package.json" with { type: "json" };
import { registerConfig } from "./commands/config.js";
import { registerDoctor } from "./commands/doctor.js";
import { registerIndex } from "./commands/index-cmd.js";
import { registerPrices } from "./commands/prices.js";
import { registerSessions } from "./commands/sessions.js";
import { UserError } from "./commands/shared.js";
import { registerStatusline } from "./commands/statusline.js";
import { registerStubs } from "./commands/stubs.js";
import { registerUi } from "./commands/ui.js";
import { registerUsage } from "./commands/usage.js";
import { cErr as pc } from "./utils/colors.js";
import { ensureConfig } from "./utils/config.js";

const program = new Command();

program
	.name("cctab")
	.description(
		"Know exactly what Claude Code costs you — live in your statusline.",
	)
	.version(pkg.version, "-v, --version")
	.enablePositionalOptions()
	.option("--no-color", "disable colors (NO_COLOR is respected too)")
	.showHelpAfterError("(run with --help for usage)")
	.addHelpText(
		"after",
		`
Get started:
  $ cctab statusline install    add live cost to Claude Code's statusline
  $ cctab usage                 see today / 7d / 30d / all-time cost`,
	);

registerStatusline(program);
registerUsage(program);
registerSessions(program);
registerDoctor(program);
registerConfig(program);
registerPrices(program);
registerIndex(program);
registerUi(program);
registerStubs(program);

// Create the config file with defaults on first run (best effort, never fatal).
program.hook("preAction", () => {
	try {
		ensureConfig();
	} catch {
		// read-only home directory etc.: defaults still apply
	}
});

program.exitOverride();

try {
	await program.parseAsync(process.argv);
} catch (err) {
	if (err instanceof CommanderError) {
		process.exitCode = err.exitCode;
	} else if (err instanceof UserError) {
		process.stderr.write(`${pc.red("error:")} ${err.message}\n`);
		process.exitCode = 1;
	} else {
		const message = err instanceof Error ? err.message : String(err);
		process.stderr.write(`${pc.red("cctab failed:")} ${message}\n`);
		if (
			process.argv.includes("--verbose") &&
			err instanceof Error &&
			err.stack
		) {
			process.stderr.write(`${pc.dim(err.stack)}\n`);
		}
		process.exitCode = 1;
	}
}
