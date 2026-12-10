import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		// Pin the timezone so date-range tests are deterministic on every CI runner.
		env: { TZ: "UTC", NO_COLOR: "1" },
	},
});
