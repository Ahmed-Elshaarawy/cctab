import { describe, expect, it } from "vitest";
import {
	addDays,
	dayKey,
	inRange,
	lastDays,
	parseDay,
	rangeFromArgs,
} from "../src/utils/dates.js";

// vitest.config.ts pins TZ=UTC, so local midnight == UTC midnight here.
const now = new Date("2026-12-10T15:30:00Z");

describe("dayKey", () => {
	it("formats the local calendar day", () => {
		expect(dayKey(Date.parse("2026-11-30T23:50:05Z"))).toBe("2026-11-30");
		expect(dayKey(Date.parse("2026-12-01T00:10:00Z"))).toBe("2026-12-01");
	});
});

describe("parseDay", () => {
	it.each([
		["today", "2026-12-10"],
		["yesterday", "2026-12-09"],
		["7d", "2026-12-03"],
		["2w", "2026-11-26"],
		["2026-01-31", "2026-01-31"],
		["20260131", "2026-01-31"],
	])("%s → %s", (input, expected) => {
		expect(dayKey(parseDay(input, now))).toBe(expected);
	});

	it.each(["2026-02-30", "tomorrow", "12/10/2026", ""])(
		"rejects %j",
		(input) => {
			expect(() => parseDay(input, now)).toThrow(/Invalid date/);
		},
	);
});

describe("ranges", () => {
	it("lastDays(1) is today only", () => {
		const r = lastDays(1, now);
		expect(inRange(Date.parse("2026-12-10T00:00:00Z"), r)).toBe(true);
		expect(inRange(Date.parse("2026-12-09T23:59:59Z"), r)).toBe(false);
	});

	it("lastDays(7) includes today and the 6 days before", () => {
		const r = lastDays(7, now);
		expect(dayKey(r.from)).toBe("2026-12-04");
		expect(dayKey(r.to)).toBe("2026-12-11");
	});

	it("--until is inclusive of the whole day", () => {
		const r = rangeFromArgs("2026-12-01", "2026-12-01", now);
		expect(inRange(Date.parse("2026-12-01T23:59:59Z"), r)).toBe(true);
		expect(inRange(Date.parse("2026-12-02T00:00:00Z"), r)).toBe(false);
	});

	it("rejects since after until", () => {
		expect(() => rangeFromArgs("2026-12-05", "2026-12-01", now)).toThrow(
			/--since/,
		);
	});

	it("addDays steps calendar days", () => {
		expect(dayKey(addDays(new Date(2026, 1, 28), 1))).toBe("2026-03-01");
	});
});
