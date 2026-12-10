import { defineConfig } from "tsup";

export default defineConfig({
	// Two entries: the full CLI, and a tiny statusline entry that must start fast
	// (no commander, no zod). cli.ts dispatches `cctab statusline` to the same module.
	entry: {
		cli: "src/cli.ts",
		statusline: "src/statusline/main.ts",
	},
	format: ["esm"],
	target: "node22",
	platform: "node",
	splitting: true,
	clean: true,
	sourcemap: false,
	minify: false,
	shims: false,
	banner: { js: "#!/usr/bin/env node" },
});
