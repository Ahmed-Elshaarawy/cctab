import type { Command } from "commander";
import { defaultDbPath, openDb } from "../core/db.js";
import { logFileFromPath } from "../core/discover.js";
import { updateIndex } from "../core/indexer.js";
import { claudeDirFromTranscript, resolveClaudeDir } from "../core/paths.js";
import { loadIndex } from "./shared.js";

export function registerIndex(program: Command): void {
	program
		.command("index")
		.description(
			"Update the usage index now (the statusline runs this in the background)",
		)
		.option(
			"--file <path>",
			"only index this transcript (fast path used by the statusline)",
		)
		.option(
			"--claude-dir <path>",
			"Claude Code data folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)",
		)
		.option("--quiet", "no output")
		.option("--verbose", "show details on stderr")
		.action(
			async (opts: {
				file?: string;
				claudeDir?: string;
				quiet?: boolean;
				verbose?: boolean;
			}) => {
				if (opts.file) {
					const dir =
						claudeDirFromTranscript(opts.file) ??
						resolveClaudeDir(opts.claudeDir);
					const db = openDb(defaultDbPath(dir));
					try {
						await updateIndex(db, [logFileFromPath(opts.file)]);
					} finally {
						db.close();
					}
					return;
				}
				const { db, result } = await loadIndex(opts);
				db.close();
				if (!opts.quiet && !opts.verbose) {
					process.stdout.write(
						`Indexed ${result.filesSeen} files (${result.filesRead} changed, ${result.newEvents} new responses).\n`,
					);
				}
			},
		);
}
