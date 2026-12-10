import os from "node:os";
import path from "node:path";

/** Where Claude Code keeps its data: --claude-dir, then $CLAUDE_CONFIG_DIR, then ~/.claude. */
export function resolveClaudeDir(
	explicit?: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const raw =
		explicit || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
	return path.resolve(expandHome(raw));
}

export function expandHome(p: string): string {
	if (p === "~") return os.homedir();
	if (p.startsWith("~/") || p.startsWith("~\\"))
		return path.join(os.homedir(), p.slice(2));
	return p;
}

/** OS-appropriate cache directory for cctab's SQLite index. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.CCTAB_CACHE_DIR) return path.resolve(env.CCTAB_CACHE_DIR);
	const home = os.homedir();
	switch (process.platform) {
		case "win32":
			return path.join(
				env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
				"cctab",
				"Cache",
			);
		case "darwin":
			return path.join(home, "Library", "Caches", "cctab");
		default:
			return path.join(
				env.XDG_CACHE_HOME || path.join(home, ".cache"),
				"cctab",
			);
	}
}

/** cctab's config directory (same path on every OS, easy to find and document). */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.CCTAB_CONFIG_DIR) return path.resolve(env.CCTAB_CONFIG_DIR);
	return path.join(
		env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
		"cctab",
	);
}
