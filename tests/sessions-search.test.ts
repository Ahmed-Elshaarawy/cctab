import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { clip, runSessionsSearch } from "../src/commands/sessions-search.js";
import { discoverLogFiles } from "../src/core/discover.js";
import {
	hasFullTextSearch,
	MARK_END,
	MARK_START,
	openSearchDb,
	searchDbPath,
	searchMessages,
	toFtsQuery,
	updateSearchIndex,
} from "../src/core/search.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-search-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

const now = new Date("2026-12-10T12:00:00Z");
const search = (q: string, o = {}) =>
	runSessionsSearch(q, { claudeDir: FIXTURE_CLAUDE_DIR, ...o }, now, 100);

function copyFixtures() {
	const dir = path.join(tmp(), "claude");
	fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
	return dir;
}

describe("toFtsQuery", () => {
	it("ANDs quoted words, prefixes the last, keeps phrases", () => {
		expect(toFtsQuery("login test")).toBe('"login" AND "test"*');
		expect(toFtsQuery('"session timeout" docs')).toBe(
			'"session timeout" AND "docs"*',
		);
		expect(toFtsQuery('fix "rate limit"')).toBe('"fix" AND "rate limit"');
		expect(toFtsQuery('a"b OR c*')).toBe('"ab" AND "OR" AND "c*"*');
		expect(toFtsQuery("  -- ** ")).toBeNull();
		expect(toFtsQuery("")).toBeNull();
	});
});

// Some Node 22 releases build SQLite without FTS5; search refuses clearly there (tested below).
const fts = hasFullTextSearch();

describe.skipIf(!fts)("search index", () => {
	it("indexes prompts and replies only, and updates incrementally", async () => {
		const dir = copyFixtures();
		const db = openSearchDb(searchDbPath(dir));
		const first = await updateSearchIndex(db, discoverLogFiles(dir));
		// A: 2 prompts + 2 replies; subagent: 1 prompt + 2 replies ("[redacted]" too); B: 1 + 1 + 2 "[redacted]"
		expect(first.added).toBeGreaterThan(0);
		expect(searchMessages(db, "races")).toEqual([]); // thinking is never indexed
		expect(searchMessages(db, "login.test.ts")).toEqual([]); // nor tool calls
		expect(searchMessages(db, "Hidden meta")).toEqual([]); // nor injected text
		expect(searchMessages(db, "cafe").map((h) => h.sessionId)).toEqual([
			SID_B,
			SID_B,
		]);

		const again = await updateSearchIndex(db, discoverLogFiles(dir));
		expect(again).toEqual({ filesRead: 0, added: 0, removedFiles: 0 });

		const file = path.join(
			dir,
			"projects",
			"C--Users-dev-beta",
			`${SID_B}.jsonl`,
		);
		fs.appendFileSync(
			file,
			`${JSON.stringify({ type: "user", uuid: "new-1", timestamp: "2026-12-06T00:00:00.000Z", sessionId: SID_B, message: { content: "Now translate the pricing table" } })}\n`,
		);
		const grown = await updateSearchIndex(db, discoverLogFiles(dir));
		expect(grown).toMatchObject({ filesRead: 1, added: 1 });
		expect(searchMessages(db, "translate")).toHaveLength(1);

		// Claude Code deleted the transcript: its text leaves the index too.
		fs.rmSync(file);
		expect(
			(await updateSearchIndex(db, discoverLogFiles(dir))).removedFiles,
		).toBe(1);
		expect(searchMessages(db, "pricing")).toEqual([]);
		expect(searchMessages(db, "login").length).toBeGreaterThan(0);
		db.close();
	});

	it("re-reads a rewritten (shorter) transcript from the start", async () => {
		const dir = copyFixtures();
		const db = openSearchDb(searchDbPath(dir));
		await updateSearchIndex(db, discoverLogFiles(dir));
		const file = path.join(
			dir,
			"projects",
			"C--Users-dev-beta",
			`${SID_B}.jsonl`,
		);
		fs.writeFileSync(
			file,
			`${JSON.stringify({ type: "user", uuid: "only", timestamp: "2026-12-06T00:00:00.000Z", sessionId: SID_B, message: { content: "Shorter rewrite" } })}\n`,
		);
		await updateSearchIndex(db, discoverLogFiles(dir));
		expect(searchMessages(db, "cafe")).toEqual([]);
		expect(searchMessages(db, "shorter")).toHaveLength(1);
		db.close();
	});
});

describe.runIf(!fts)("without FTS5 in Node's SQLite", () => {
	it("refuses with a clear message and leaves no index file behind", async () => {
		const cache = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-nofts-"));
		const prev = process.env.CCTAB_CACHE_DIR;
		process.env.CCTAB_CACHE_DIR = cache;
		try {
			await expect(
				runSessionsSearch("anything", { claudeDir: FIXTURE_CLAUDE_DIR }),
			).rejects.toThrow(/full-text search/);
			expect(
				fs.readdirSync(cache).filter((f) => f.startsWith("search")),
			).toEqual([]);
		} finally {
			process.env.CCTAB_CACHE_DIR = prev;
		}
	});
});

describe.skipIf(!fts)("cctab sessions search", () => {
	it("groups matches by session with highlighted snippets", async () => {
		expect(await search("login")).toMatchSnapshot();
	});

	it("finds subagent text, filters by project and date, and outputs JSON", async () => {
		const json = JSON.parse(await search("timeout setting", { json: true }));
		expect(json.sessions).toHaveLength(1);
		expect(json.sessions[0]).toMatchObject({
			id: SID_A,
			title: "Fixture session alpha",
		});
		expect(
			json.sessions[0].snippets.some((s: { subagent: boolean }) => s.subagent),
		).toBe(true);
		expect(json.sessions[0].snippets[0].text).toContain("**");
		expect(await search("login", { project: "beta" })).toMatch(
			/^No messages match/,
		);
		expect(await search("login", { since: "2026-12-02" })).toMatch(
			/^No messages match/,
		);
	});

	it("keeps the index separate and deletes it with --clear", async () => {
		await search("login");
		const p = searchDbPath(FIXTURE_CLAUDE_DIR);
		expect(fs.existsSync(p)).toBe(true);
		expect(path.basename(p)).toMatch(/^search/);
		expect(await search("", { clear: true })).toMatch(
			/^Deleted the search index/,
		);
		expect(fs.existsSync(p)).toBe(false);
		expect(await search("", { clear: true })).toBe(
			"There is no search index to delete.",
		);
	});

	it("rejects empty queries", async () => {
		await expect(search("  ")).rejects.toThrow(/Give some words/);
	});
});

describe("clip", () => {
	it("cuts long snippets without leaving a highlight open", () => {
		const s = `aaaa ${MARK_START}bbbbbbbbbbbbbbbb${MARK_END} cc`;
		expect(clip(s, Number.POSITIVE_INFINITY)).toBe(s);
		expect(clip(s, 100)).toBe(s);
		expect(clip(s, 12)).toBe(`aaaa ${MARK_START}bbbbbb${MARK_END}…`);
	});
});
