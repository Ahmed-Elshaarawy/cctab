import { describe, expect, it } from "vitest";
import {
	baseName,
	compact,
	money,
	shortDate,
} from "../src/ui/client/format.js";
import { niceTicks } from "../src/ui/client/scale.js";

describe("ui client helpers", () => {
	it("picks clean axis ticks that cover the max", () => {
		expect(niceTicks(0.36)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
		expect(niceTicks(1234)).toEqual([0, 500, 1000, 1500]);
		expect(niceTicks(0)).toEqual([0, 1]);
		for (const max of [0.07, 3, 47, 999, 123456]) {
			const t = niceTicks(max);
			expect(t[0]).toBe(0);
			expect(t[t.length - 1]).toBeGreaterThanOrEqual(max);
			expect(t.length).toBeLessThanOrEqual(6);
		}
	});

	it("formats money, counts, dates, and folders", () => {
		expect(money(1234.5)).toBe("$1,234.50");
		expect(money(0.004)).toBe("<$0.01");
		expect(money(null)).toBe("unknown");
		expect(compact(1284)).toBe("1,284");
		expect(compact(12_900)).toBe("12.9K");
		expect(shortDate("2026-12-05")).toBe("Dec 5");
		expect(baseName("C:\\Users\\dev\\beta")).toBe("beta");
		expect(baseName("/home/dev/shop-api/")).toBe("shop-api");
	});
});
