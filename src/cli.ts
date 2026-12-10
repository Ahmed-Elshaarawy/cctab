import { Command } from "commander";
import pkg from "../package.json" with { type: "json" };

const program = new Command();

program
	.name("cctab")
	.description(
		"Know exactly what Claude Code costs you — live in your statusline.",
	)
	.version(pkg.version, "-v, --version");

await program.parseAsync(process.argv);
