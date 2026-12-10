import { Command, CommanderError } from "commander";
import pkg from "../package.json" with { type: "json" };
import { registerIndex } from "./commands/index-cmd.js";
import { UserError } from "./commands/shared.js";
import { registerStubs } from "./commands/stubs.js";
import { registerUsage } from "./commands/usage.js";
import { cErr as pc } from "./utils/colors.js";

const program = new Command();

program
	.name("cctab")
	.description(
		"Know exactly what Claude Code costs you — live in your statusline.",
	)
	.version(pkg.version, "-v, --version")
	.option("--no-color", "disable colors (NO_COLOR is respected too)")
	.showHelpAfterError("(run with --help for usage)")
	.addHelpText(
		"after",
		`
Get started:
  $ cctab statusline install    add live cost to Claude Code's statusline
  $ cctab usage                 see today / 7d / 30d / all-time cost`,
	);

registerUsage(program);
registerIndex(program);
registerStubs(program);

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
