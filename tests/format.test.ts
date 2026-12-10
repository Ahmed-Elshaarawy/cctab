import { describe, expect, it } from "vitest";
import {
	baseName,
	formatCost,
	formatTokens,
	truncate,
	visibleWidth,
} from "../src/utils/format.js";

describe("formatCost", () => {
	it.each([
		[0, "$0.00"],
		[0.004, "<$0.01"],
		[0.005, "$0.01"],
		[0.42, "$0.42"],
		[12.345, "$12.35"],
		[1234.5, "$1,234.50"],
		[1234567.891, "$1,234,567.89"],
	])("%d → %s", (n, s) => expect(formatCost(n)).toBe(s));
});

describe("formatTokens", () => {
	it.each([
		[0, "0"],
		[950, "950"],
		[1000, "1K"],
		[12_345, "12.3K"],
		[4_560_000, "4.56M"],
		[123_456_789, "123M"],
		[1_200_000_000, "1.2B"],
	])("%d → %s", (n, s) => expect(formatTokens(n)).toBe(s));
});

describe("text helpers", () => {
	it("baseName handles both path separators", () => {
		expect(baseName("/home/dev/app")).toBe("app");
		expect(baseName("C:\\src\\app\\")).toBe("app");
	});

	it("visibleWidth ignores ANSI and counts emoji as 2", () => {
		expect(visibleWidth("\u001b[32mhi\u001b[0m")).toBe(2);
		expect(visibleWidth("💰 $1")).toBe(5);
	});

	it("truncate adds an ellipsis within the width", () => {
		expect(truncate("abcdefgh", 5)).toBe("abcd…");
		expect(truncate("abc", 5)).toBe("abc");
	});
});
