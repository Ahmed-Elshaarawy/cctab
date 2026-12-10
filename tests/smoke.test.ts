import { describe, expect, it } from "vitest";
import pricing from "../pricing.json" with { type: "json" };

describe("pricing.json", () => {
	it("has the current default model", () => {
		expect(pricing.models["claude-opus-5-5"].input).toBe(4);
	});
});
