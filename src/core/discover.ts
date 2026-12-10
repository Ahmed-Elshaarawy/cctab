import fs from "node:fs";
import path from "node:path";
import type { LogFile } from "./types.js";

const readDir = (p: string): fs.Dirent[] => {
	try {
		return fs.readdirSync(p, { withFileTypes: true });
	} catch {
		return [];
	}
};

/**
 * Lists every session log under `<claudeDir>/projects`:
 *   <projectDir>/<sessionId>.jsonl                      main transcript
 *   <projectDir>/<sessionId>/subagents/agent-*.jsonl    subagent transcripts (same session)
 * Anything else (memory/, tool-results/, *.meta.json) is ignored.
 */
export function discoverLogFiles(claudeDir: string): LogFile[] {
	const root = path.join(claudeDir, "projects");
	const out: LogFile[] = [];
	for (const proj of readDir(root)) {
		if (!proj.isDirectory()) continue;
		const projPath = path.join(root, proj.name);
		for (const entry of readDir(projPath)) {
			if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				out.push({
					path: path.join(projPath, entry.name),
					projectDir: proj.name,
					sessionId: entry.name.slice(0, -".jsonl".length),
					isSubagent: false,
				});
			} else if (entry.isDirectory()) {
				const subDir = path.join(projPath, entry.name, "subagents");
				for (const sub of readDir(subDir)) {
					if (sub.isFile() && sub.name.endsWith(".jsonl")) {
						out.push({
							path: path.join(subDir, sub.name),
							projectDir: proj.name,
							sessionId: entry.name,
							isSubagent: true,
						});
					}
				}
			}
		}
	}
	return out;
}

/** Builds a LogFile from a transcript path (e.g. the statusline's `transcript_path`). */
export function logFileFromPath(filePath: string): LogFile {
	const abs = path.resolve(filePath);
	const parts = abs.split(path.sep);
	const name = parts.at(-1) ?? "";
	const sessionId = name.replace(/\.jsonl$/, "");
	if (parts.at(-2) === "subagents") {
		return {
			path: abs,
			projectDir: parts.at(-4) ?? "",
			sessionId: parts.at(-3) ?? sessionId,
			isSubagent: true,
		};
	}
	return {
		path: abs,
		projectDir: parts.at(-2) ?? "",
		sessionId,
		isSubagent: false,
	};
}
