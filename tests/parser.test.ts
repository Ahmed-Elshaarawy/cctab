import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverLogFiles, logFileFromPath } from "../src/core/discover.js";
import { parseFiles, parseLine, readLines } from "../src/core/parser.js";
import type { LogFile } from "../src/core/types.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const fakeFile: LogFile = {
	path: "/x/proj/s.jsonl",
	projectDir: "proj",
	sessionId: "s",
	isSubagent: false,
};

describe("discoverLogFiles", () => {
	it("finds main and subagent transcripts and ignores everything else", () => {
		const files = discoverLogFiles(FIXTURE_CLAUDE_DIR);
		const summary = files
			.map((f) => [f.projectDir, f.sessionId, f.isSubagent])
			.sort();
		expect(summary).toEqual([
			["-home-dev-alpha", SID_A, false],
			["-home-dev-alpha", SID_A, true],
			["C--Users-dev-beta", SID_B, false],
		]);
	});

	it("returns nothing for a missing directory", () => {
		expect(
			discoverLogFiles(path.join(os.tmpdir(), "cctab-does-not-exist")),
		).toEqual([]);
	});

	it("maps a subagent transcript path back to its parent session", () => {
		const p = path.join(
			"/c",
			"projects",
			"proj",
			"sess-1",
			"subagents",
			"agent-x.jsonl",
		);
		expect(logFileFromPath(p)).toMatchObject({
			projectDir: "proj",
			sessionId: "sess-1",
			isSubagent: true,
		});
	});
});

describe("parseFiles on fixtures", () => {
	it("deduplicates responses split across content-block lines", async () => {
		const { events } = await parseFiles(discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const ids = events.map((e) => e.key.split(":")[0]).sort();
		expect(ids).toEqual([
			"msg_A1",
			"msg_A2",
			"msg_B1",
			"msg_B2",
			"msg_B3",
			"msg_S1",
			"msg_S2",
		]);
	});

	it("skips synthetic and unknown record types, counting only malformed lines as invalid", async () => {
		const { stats } = await parseFiles(discoverLogFiles(FIXTURE_CLAUDE_DIR));
		expect(stats.invalid).toBe(1);
		expect(stats.invalidReasons).toEqual({ "not a JSON object": 1 });
	});

	it("attributes subagent usage to the parent session and keeps the real cwd", async () => {
		const { events } = await parseFiles(discoverLogFiles(FIXTURE_CLAUDE_DIR));
		const s1 = events.find((e) => e.key.startsWith("msg_S1"));
		expect(s1).toMatchObject({
			sessionId: SID_A,
			isSidechain: true,
			project: "/home/dev/alpha",
			webSearchRequests: 2,
		});
		const b1 = events.find((e) => e.key.startsWith("msg_B1"));
		expect(b1?.project).toBe("C:\\Users\\dev\\beta");
	});

	it("prices old-style cache writes (no 5m/1h breakdown) as 5m", async () => {
		const { events } = await parseFiles(discoverLogFiles(FIXTURE_CLAUDE_DIR));
		expect(events.find((e) => e.key.startsWith("msg_A2"))).toMatchObject({
			cacheWrite5mTokens: 2000,
			cacheWrite1hTokens: 0,
		});
	});
});

describe("parseLine tolerance", () => {
	const base = {
		type: "assistant",
		timestamp: "2026-12-01T00:00:00Z",
		message: {
			id: "m1",
			model: "claude-opus-5-5",
			usage: { input_tokens: 1, output_tokens: 2 },
		},
	};

	it("accepts minimal records and fills defaults", () => {
		const p = parseLine(JSON.stringify(base), fakeFile);
		expect(p.kind).toBe("usage");
		if (p.kind === "usage") {
			expect(p.event).toMatchObject({
				key: "m1",
				sessionId: "s",
				project: "proj",
				cacheReadTokens: 0,
			});
		}
	});

	it("tolerates unexpected field types without crashing", () => {
		const weird = {
			...base,
			message: {
				...base.message,
				usage: { input_tokens: "nope", output_tokens: 5, speed: 42 },
			},
		};
		const p = parseLine(JSON.stringify(weird), fakeFile);
		expect(p.kind).toBe("usage");
		if (p.kind === "usage") expect(p.event.inputTokens).toBe(0);
	});

	it("flags an assistant record with usage but no model as invalid", () => {
		const bad = { ...base, message: { usage: {} } };
		expect(parseLine(JSON.stringify(bad), fakeFile).kind).toBe("invalid");
	});

	it("ignores unknown record types and non-usage records", () => {
		expect(
			parseLine('{"type":"brand-new-type","usage":1}', fakeFile).kind,
		).toBe("ignored");
		expect(parseLine('{"type":"user","message":{}}', fakeFile).kind).toBe(
			"ignored",
		);
		expect(parseLine("", fakeFile).kind).toBe("ignored");
	});

	it("reads cost-state and ai-title records", () => {
		expect(
			parseLine(
				'{"type":"cost-state","sessionId":"x","totalCostUSD":1.5}',
				fakeFile,
			),
		).toEqual({
			kind: "cost-state",
			reported: [
				{
					sessionId: "x",
					startTime: 0,
					model: "",
					cost: 1.5,
					inputTokens: 0,
					outputTokens: 0,
					cacheWrite5mTokens: 0,
					cacheWrite1hTokens: 0,
					cacheReadTokens: 0,
					webSearchRequests: 0,
				},
			],
		});
		const withModels = parseLine(
			'{"type":"cost-state","sessionId":"x","totalCostUSD":1,"startTime":5,"modelUsage":{"claude-opus-5-5":{"costUSD":1,"inputTokens":3,"cacheCreationInputTokens":30,"cacheCreationEphemeral1hInputTokens":10,"future":true}}}',
			fakeFile,
		);
		expect(withModels).toMatchObject({
			kind: "cost-state",
			reported: [
				{
					startTime: 5,
					model: "claude-opus-5-5",
					cost: 1,
					inputTokens: 3,
					cacheWrite5mTokens: 20,
					cacheWrite1hTokens: 10,
				},
			],
		});
		expect(
			parseLine('{"type":"ai-title","sessionId":"x","aiTitle":"Hi"}', fakeFile),
		).toEqual({
			kind: "title",
			sessionId: "x",
			title: "Hi",
		});
	});
});

describe("readLines", () => {
	const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-"));

	it("yields byte offsets that resume exactly, and holds back a partial last line", async () => {
		const file = path.join(tmp(), "s.jsonl");
		fs.writeFileSync(file, '{"a":"é"}\r\n{"b":2}\n{"c":3');
		const first: { line: string; end: number }[] = [];
		for await (const l of readLines(file)) first.push(l);
		expect(first.map((l) => l.line)).toEqual(['{"a":"é"}', '{"b":2}']);
		const resumeAt = first.at(-1)?.end ?? 0;
		expect(resumeAt).toBe(Buffer.byteLength('{"a":"é"}\r\n{"b":2}\n'));

		fs.appendFileSync(file, "}\n");
		const rest: string[] = [];
		for await (const l of readLines(file, resumeAt)) rest.push(l.line);
		expect(rest).toEqual(['{"c":3}']);
	});

	it("handles lines larger than the read chunk", async () => {
		const file = path.join(tmp(), "big.jsonl");
		const big = `{"x":"${"y".repeat(3 << 20)}"}`;
		fs.writeFileSync(file, `${big}\n{"z":1}\n`);
		const lines: number[] = [];
		for await (const l of readLines(file)) lines.push(l.line.length);
		expect(lines).toEqual([big.length, 7]);
	});
});
