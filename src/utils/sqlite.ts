import { createRequire } from "node:module";

// The only place that loads node:sqlite. On Node 22 it prints
// "ExperimentalWarning: SQLite is an experimental feature" to stderr; users must never see that.
// The warning is emitted synchronously while the module loads, so we filter it around require().

type SqliteModule = typeof import("node:sqlite");
export type Database = import("node:sqlite").DatabaseSync;

let mod: SqliteModule | undefined;

export function loadSqlite(): SqliteModule {
	if (mod) return mod;
	const original = process.emitWarning;
	process.emitWarning = function (
		this: unknown,
		warning: string | Error,
		...rest: unknown[]
	) {
		const message = typeof warning === "string" ? warning : warning?.message;
		if (typeof message === "string" && /sqlite/i.test(message)) return;
		// biome-ignore lint/suspicious/noExplicitAny: forwarding the original overloaded signature
		return (original as any).call(process, warning, ...rest);
	} as typeof process.emitWarning;
	try {
		mod = createRequire(import.meta.url)("node:sqlite") as SqliteModule;
	} finally {
		process.emitWarning = original;
	}
	return mod;
}
