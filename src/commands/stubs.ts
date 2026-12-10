import type { Command } from "commander";
import { c as pc } from "../utils/colors.js";

const COMING: [name: string, version: string, description: string][] = [
	["sessions", "v0.2", "Search, browse, resume, and export past sessions"],
	["doctor", "v0.3", "Analyze CLAUDE.md and context usage, suggest trims"],
	["ui", "v0.4", "Local web dashboard"],
	["run", "v1.0", "Parallel Claude Code sessions on git worktrees"],
];

export function registerStubs(program: Command): void {
	for (const [name, version, description] of COMING) {
		program
			.command(name)
			.description(`${description} ${pc.dim(`(coming in ${version})`)}`)
			.allowUnknownOption()
			.allowExcessArguments()
			.action(() => {
				process.stdout.write(
					`${pc.bold(`cctab ${name}`)} is coming in ${version}. Follow the repo for updates.\n`,
				);
			});
	}
}
