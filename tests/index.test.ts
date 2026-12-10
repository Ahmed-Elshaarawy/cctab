import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runUsage } from "../src/commands/usage.js";
import {
	openDb,
	queryEvents,
	SCHEMA_VERSION,
	sessionMeta,
} from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { totalInvalidLines, updateIndex } from "../src/core/indexer.js";
import { parseFiles } from "../src/core/parser.js";
import { claudeDirFromTranscript, indexFileName } from "../src/core/paths.js";
import { ALL_TIME } from "../src/utils/dates.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

let claudeDir: string;
let dbPath: string;

beforeEach(() => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-idx-"));
	claudeDir = path.join(tmp, "claude");
	fs.cpSync(FIXTURE_CLAUDE_DIR, claudeDir, { recursive: true });
	dbPath = path.join(tmp, "cache", "index.sqlite");
});

const sessionAFile = () =>
	path.join(claudeDir, "projects", "-home-dev-alpha", `${SID_A}.jsonl`);

const line = (id: string, ts = "2026-12-09T12:00:00.000Z") =>
	`${JSON.stringify({
		type: "assistant",
		timestamp: ts,
		sessionId: SID_A,
		cwd: "/home/dev/alpha",
		requestId: `req_${id}`,
		message: {
			id,
			model: "claude-opus-5-5",
			usage: { input_tokens: 1, output_tokens: 1 },
		},
	})}\n`;

describe("updateIndex", () => {
	it("indexes the same deduplicated events as the plain parser", async () => {
		const db = openDb(dbPath);
		const files = discoverLogFiles(claudeDir);
		const r = await updateIndex(db, files);
		expect(r.filesRead).toBe(3);
		expect(r.newEvents).toBe(7);
		const fromDb = queryEvents(db, ALL_TIME)
			.map((e) => e.key)
			.sort();
		const fromParser = (await parseFiles(files)).events
			.map((e) => e.key)
			.sort();
		expect(fromDb).toEqual(fromParser);
		expect(totalInvalidLines(db)).toBe(1);
	});

	it("stores session titles and Claude Code's reported cost", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		expect(sessionMeta(db).get(SID_A)).toEqual({
			title: "Fixture session alpha",
			reportedCost: 0.23551,
		});
	});

	it("skips unchanged files on the next run", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		const again = await updateIndex(db, discoverLogFiles(claudeDir));
		expect(again.filesRead).toBe(0);
		expect(again.newEvents).toBe(0);
	});

	it("reads only appended lines", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		fs.appendFileSync(sessionAFile(), line("msg_NEW"));
		const r = await updateIndex(db, discoverLogFiles(claudeDir));
		expect(r.filesRead).toBe(1);
		expect(r.stats.lines).toBe(1);
		expect(r.newEvents).toBe(1);
	});

	it("waits for a partially written line to be completed", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		const full = line("msg_PART");
		fs.appendFileSync(sessionAFile(), full.slice(0, 40));
		expect((await updateIndex(db, discoverLogFiles(claudeDir))).newEvents).toBe(
			0,
		);
		fs.appendFileSync(sessionAFile(), full.slice(40));
		expect((await updateIndex(db, discoverLogFiles(claudeDir))).newEvents).toBe(
			1,
		);
	});

	it("re-reads a file that was rewritten shorter", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		fs.writeFileSync(sessionAFile(), line("msg_ONLY"));
		await updateIndex(db, discoverLogFiles(claudeDir));
		const keys = queryEvents(db, { ...ALL_TIME, sessionId: SID_A }).map(
			(e) => e.key.split(":")[0],
		);
		// Main-file events replaced; subagent events (separate file) untouched.
		expect(keys.sort()).toEqual(["msg_ONLY", "msg_S1", "msg_S2"]);
	});

	it("keeps history when Claude Code deletes an old transcript", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		fs.rmSync(path.join(claudeDir, "projects", "C--Users-dev-beta"), {
			recursive: true,
		});
		await updateIndex(db, discoverLogFiles(claudeDir));
		expect(queryEvents(db, { ...ALL_TIME, sessionId: SID_B })).toHaveLength(3);
	});

	it("rebuilds when the schema version changes", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(
			String(SCHEMA_VERSION - 1),
		);
		db.close();
		const reopened = openDb(dbPath);
		expect(queryEvents(reopened, ALL_TIME)).toHaveLength(0);
		expect(
			(await updateIndex(reopened, discoverLogFiles(claudeDir))).newEvents,
		).toBe(7);
	});
});

describe("queryEvents filters", () => {
	it("filters by time range and project substring (case-insensitive)", async () => {
		const db = openDb(dbPath);
		await updateIndex(db, discoverLogFiles(claudeDir));
		const dec1 = {
			from: Date.parse("2026-12-01T00:00:00Z"),
			to: Date.parse("2026-12-02T00:00:00Z"),
		};
		expect(queryEvents(db, dec1)).toHaveLength(3); // A2, S1, S2
		expect(queryEvents(db, { ...ALL_TIME, project: "BETA" })).toHaveLength(3);
		expect(queryEvents(db, { ...ALL_TIME, project: "100%_nope" })).toHaveLength(
			0,
		);
	});
});

describe("one index per Claude Code folder", () => {
	it("keeps the default name for ~/.claude and hashes other folders", () => {
		expect(indexFileName(path.join(os.homedir(), ".claude"))).toBe(
			"index.sqlite",
		);
		const other = indexFileName(path.join(os.tmpdir(), "work-claude"));
		expect(other).toMatch(/^index-[0-9a-f]+\.sqlite$/);
		expect(indexFileName(path.join(os.tmpdir(), "work-claude"))).toBe(other);
		expect(indexFileName(path.join(os.tmpdir(), "other-claude"))).not.toBe(
			other,
		);
	});

	it("finds the Claude folder of a transcript, subagents included", () => {
		const root = path.join(os.tmpdir(), "cfg");
		expect(
			claudeDirFromTranscript(path.join(root, "projects", "-p", "s.jsonl")),
		).toBe(path.resolve(root));
		expect(
			claudeDirFromTranscript(
				path.join(root, "projects", "-p", "s", "subagents", "agent-1.jsonl"),
			),
		).toBe(path.resolve(root));
		expect(
			claudeDirFromTranscript(path.join(root, "elsewhere", "s.jsonl")),
		).toBeNull();
		expect(claudeDirFromTranscript(undefined)).toBeNull();
	});

	it("never mixes two folders in one report", async () => {
		const usage = (claudeDir: string) =>
			runUsage({ claudeDir, json: true }).then(
				(s) => JSON.parse(s).periods.at(-1).responses,
			);
		const empty = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "cctab-empty-")),
			"claude",
		);
		fs.mkdirSync(path.join(empty, "projects"), { recursive: true });
		expect(await usage(FIXTURE_CLAUDE_DIR)).toBe(7);
		expect(await usage(empty)).toBe(0);
		expect(await usage(FIXTURE_CLAUDE_DIR)).toBe(7);
	});
});
