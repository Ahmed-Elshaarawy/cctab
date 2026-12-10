// Stand-in for `claude -p --output-format stream-json` in tests: no network, no cost.
// FAKE_CLAUDE_MODE: edit (default) | budget | crash.  FAKE_CLAUDE_ARGS: file to append argv to.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_ARGS)
	fs.appendFileSync(
		process.env.FAKE_CLAUDE_ARGS,
		`${JSON.stringify({ cwd: process.cwd(), args })}\n`,
	);
const sid = args[args.indexOf("--session-id") + 1];
const say = (o) =>
	process.stdout.write(`${JSON.stringify({ session_id: sid, ...o })}\n`);
const usage = {
	input_tokens: 2000,
	output_tokens: 1000,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
};
const mode = process.env.FAKE_CLAUDE_MODE ?? "edit";

say({ type: "system", subtype: "init" });
if (mode === "crash") {
	process.stderr.write("Error: something went wrong\n");
	process.exit(1);
}
say({
	type: "assistant",
	message: {
		id: "m1",
		model: "claude-sonnet-4-5",
		usage,
		content: [{ type: "tool_use", name: "Write", input: {} }],
	},
});
fs.writeFileSync(path.join(process.cwd(), "made-by-run.txt"), "hello\n");
say({
	type: "assistant",
	message: {
		id: "m2",
		model: "claude-sonnet-4-5",
		usage,
		content: [{ type: "text", text: "done" }],
	},
});
say({
	type: "result",
	subtype: mode === "budget" ? "error_max_budget_usd" : "success",
	is_error: mode === "budget",
	total_cost_usd: 0.05,
	num_turns: 2,
});
