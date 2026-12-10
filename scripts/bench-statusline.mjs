#!/usr/bin/env node
// Statusline speed benchmark. Run `pnpm bench` (builds first).
//   node scripts/bench-statusline.mjs            fixture index in a temp cache
//   node scripts/bench-statusline.mjs --real     your real index (~/.claude)
//   node scripts/bench-statusline.mjs --runs 50
// Reports wall time per run, the time spent in cctab's own code, and Node's bare startup for comparison.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const runs = Number(args[args.indexOf("--runs") + 1]) || 30;
const real = args.includes("--real");
const statusline = path.join(root, "dist", "statusline.js");
const cli = path.join(root, "dist", "cli.js");
const input = fs.readFileSync(
	path.join(root, "tests", "fixtures", "statusline-input.json"),
);

if (!fs.existsSync(statusline)) {
	console.error("dist/statusline.js not found: run `pnpm build` first.");
	process.exit(1);
}

const env = { ...process.env, CCTAB_TIMING: "1" };
if (!real) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-bench-"));
	env.CCTAB_CACHE_DIR = path.join(tmp, "cache");
	env.CCTAB_CONFIG_DIR = path.join(tmp, "config");
	spawnSync(
		process.execPath,
		[
			cli,
			"index",
			"--quiet",
			"--claude-dir",
			path.join(root, "tests", "fixtures", "claude"),
		],
		{
			env,
		},
	);
}

function time(argv, stdin) {
	const t = process.hrtime.bigint();
	const r = spawnSync(process.execPath, argv, { input: stdin, env });
	const wall = Number(process.hrtime.bigint() - t) / 1e6;
	const own = /([\d.]+) ms in our code/.exec(r.stderr?.toString() ?? "");
	return { wall, own: own ? Number(own[1]) : Number.NaN, ok: r.status === 0 };
}

const stats = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
	return { median: q(0.5), p95: q(0.95), min: s[0] };
};
const fmt = (o) =>
	`median ${o.median.toFixed(1)} ms · p95 ${o.p95.toFixed(1)} ms · min ${o.min.toFixed(1)} ms`;

time([statusline], input); // warm the OS file cache
const node = [];
const wall = [];
const own = [];
let failures = 0;
for (let i = 0; i < runs; i++) {
	node.push(time(["-e", "0"]).wall);
	const r = time([statusline], input);
	wall.push(r.wall);
	own.push(r.own);
	if (!r.ok) failures++;
}

console.log(
	`cctab statusline benchmark: ${runs} runs, ${real ? "real index" : "fixture index"}, ${process.platform} ${process.arch}, Node ${process.versions.node}\n`,
);
console.log(`  node -e 0 (startup floor)  ${fmt(stats(node))}`);
console.log(`  statusline, wall time      ${fmt(stats(wall))}`);
console.log(
	`  statusline, cctab's code   ${fmt(stats(own))}   (target: median < 30 ms)`,
);
if (failures) console.log(`\n  ${failures} run(s) exited non-zero`);
process.exitCode = failures ? 1 : 0;
