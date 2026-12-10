import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests never touch the real cctab cache or config: every run gets throwaway folders
// (individual tests may still point these at their own temp dirs).
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-test-"));
// Git must never find a repository above the temp folder (a home folder can be one): tests
// that make repos make them inside it. Both spellings (Windows 8.3 short names) are listed.
const ceilings = [
	...new Set([path.dirname(scratch), fs.realpathSync.native(os.tmpdir())]),
].join(path.delimiter);

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		// Pin the timezone so date-range tests are deterministic on every CI runner.
		env: {
			TZ: "UTC",
			NO_COLOR: "1",
			CCTAB_CACHE_DIR: path.join(scratch, "cache"),
			CCTAB_CONFIG_DIR: path.join(scratch, "config"),
			GIT_CEILING_DIRECTORIES: ceilings,
		},
		// Several tests build a fresh index from copied fixtures; slow CI runners need more than 5 s.
		testTimeout: 15_000,
	},
});
