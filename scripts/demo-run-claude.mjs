// A pretend `claude -p --output-format stream-json` for the `cctab run` GIF (docs/run.tape).
// Invented and offline: no network, no cost. It "works" for a few seconds, using tools,
// then edits one file in its worktree.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const sid = args[args.indexOf("--session-id") + 1] ?? "0";
const say = (o) =>
	process.stdout.write(`${JSON.stringify({ session_id: sid, ...o })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each run takes a different path, so the three rows of the table differ.
const variant = Number.parseInt(sid.slice(0, 2), 16) % 3;
const steps = [
	["Read", "Grep", "Read", "Edit", "Bash", "Edit"],
	["Grep", "Read", "Read", "Edit", "Bash"],
	["Read", "Grep", "Edit", "Bash", "Edit", "Bash", "Read"],
][variant];
const usage = (i) => ({
	input_tokens: 40 + i * 7,
	output_tokens: 900 + variant * 300,
	cache_read_input_tokens: 18_000 + i * 2_500,
	cache_creation_input_tokens: 6_000,
});

say({ type: "system", subtype: "init" });
let i = 0;
for (const tool of steps) {
	await sleep(700 + variant * 250);
	i++;
	say({
		type: "assistant",
		message: {
			id: `m${i}`,
			model: "claude-sonnet-5-5",
			usage: usage(i),
			content: [{ type: "tool_use", name: tool, input: {} }],
		},
	});
}
const file = path.join(process.cwd(), "src", "search.js");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.appendFileSync(file, `// cached query plan (approach ${variant + 1})\n`);
await sleep(500);
say({
	type: "result",
	subtype: "success",
	is_error: false,
	total_cost_usd: [0.42, 0.31, 0.57][variant],
	num_turns: steps.length,
});
