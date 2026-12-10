import { defineConfig } from "tsup";

// `pnpm build` empties dist/ first: the two builds below run in parallel, so neither cleans.
export default defineConfig([
	{
		// The full CLI, and a tiny statusline entry that must start fast (no commander, no zod).
		// cli.ts dispatches `cctab statusline` to the same module.
		entry: {
			cli: "src/cli.ts",
			statusline: "src/statusline/main.ts",
		},
		format: ["esm"],
		target: "node22",
		platform: "node",
		splitting: true,
		clean: false,
		sourcemap: false,
		minify: false,
		shims: false,
		banner: { js: "#!/usr/bin/env node" },
	},
	{
		// The `cctab ui` page: one script and one stylesheet, served by src/ui/server.ts.
		entry: { app: "src/ui/client/main.ts" },
		outDir: "dist/ui",
		format: ["iife"],
		platform: "browser",
		target: "es2022",
		clean: false,
		minify: true,
		sourcemap: false,
		outExtension: () => ({ js: ".js" }),
	},
]);
