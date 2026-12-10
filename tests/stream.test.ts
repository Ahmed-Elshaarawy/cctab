import { describe, expect, it } from "vitest";
import { StreamReader } from "../src/core/stream.js";

const usage = {
	input_tokens: 1000,
	output_tokens: 500,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
};
const msg = (id: string, content: unknown[] = []) =>
	JSON.stringify({
		type: "assistant",
		session_id: "11111111-2222-4333-8444-555555555555",
		message: { id, model: "claude-sonnet-4-5", usage, content },
	});

describe("StreamReader", () => {
	it("counts each response once, though the stream repeats it per content block", () => {
		const r = new StreamReader();
		r.push(
			JSON.stringify({
				type: "system",
				subtype: "init",
				session_id: "11111111-2222-4333-8444-555555555555",
			}),
		);
		r.push(msg("m1", [{ type: "text", text: "x" }]));
		const once = r.state.costUSD;
		expect(once).toBeGreaterThan(0);
		r.push(msg("m1", [{ type: "tool_use", name: "Edit", input: {} }]));
		expect(r.state.costUSD).toBeCloseTo(once);
		expect(r.state.lastTool).toBe("Edit");
		r.push(msg("m2"));
		expect(r.state.costUSD).toBeCloseTo(once * 2);
		expect(r.state.responses).toBe(2);
		expect(r.state.sessionId).toBe("11111111-2222-4333-8444-555555555555");
	});

	it("takes Claude Code's own total and outcome from the result line", () => {
		const r = new StreamReader();
		r.push(msg("m1"));
		r.push(
			JSON.stringify({
				type: "result",
				subtype: "error_max_budget_usd",
				is_error: true,
				total_cost_usd: 0.42,
				num_turns: 3,
			}),
		);
		expect(r.state).toMatchObject({
			done: true,
			result: "error_max_budget_usd",
			isError: true,
			costUSD: 0.42,
			turns: 3,
		});
	});

	it("ignores garbage and unknown lines", () => {
		const r = new StreamReader();
		expect(r.push("not json")).toBe(false);
		expect(r.push(JSON.stringify({ type: "stream_event", event: {} }))).toBe(
			false,
		);
		expect(
			r.push(
				JSON.stringify({
					type: "assistant",
					message: { id: "x", model: "unknown-model", usage },
				}),
			),
		).toBe(true);
		expect(r.state.costUSD).toBe(0);
	});
});
