import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		// Pin the timezone so date-range tests are deterministic on every CI runner.
		env: { TZ: "UTC", NO_COLOR: "1" },
		// Several tests build a fresh index from copied fixtures; slow CI runners need more than 5 s.
		testTimeout: 15_000,
	},
});
