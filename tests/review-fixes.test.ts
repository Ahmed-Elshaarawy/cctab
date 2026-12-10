// Regression tests for the v0.2 review findings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runSessionsExport } from "../src/commands/sessions-export.js";
import { runSessionsSearch } from "../src/commands/sessions-search.js";
import { planResume, runSessionsShow } from "../src/commands/sessions-show.js";
import { openDb } from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import {
	hasFullTextSearch,
	openSearchDb,
	searchDbPath,
	searchMessages,
	updateSearchIndex,
} from "../src/core/search.js";
import { listSessions } from "../src/core/sessions.js";
import { userEntries } from "../src/core/transcript.js";
import { stripControl } from "../src/utils/format.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-fix-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

function copyFixtures() {
	const dir = path.join(tmp(), "claude");
	fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
	return dir;
}

const rec = (o: Record<string, unknown>) => ({
	type: "user",
	uuid: "u1",
	timestamp: "2026-12-01T00:00:00Z",
	...o,
});
const line = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`;

describe("user record classification", () => {
	it("judges each text block on its own", () => {
		const [ide] = userEntries(
			rec({
				message: {
					content: [
						{
							type: "text",
							text: '<ide_opened_file path="/x/secret.ts">The user opened…</ide_opened_file>',
						},
						{ type: "text", text: "fix the bug" },
					],
				},
			}),
		);
		expect(ide).toMatchObject({ kind: "prompt", text: "fix the bug" });
		const [rem] = userEntries(
			rec({
				message: {
					content: [
						{ type: "text", text: "<system-reminder>note</system-reminder>" },
						{ type: "text", text: "fix the bug" },
					],
				},
			}),
		);
		expect(rem).toMatchObject({ kind: "prompt", text: "fix the bug" });
		expect(
			userEntries(
				rec({
					message: {
						content: [
							{ type: "text", text: "<ide_selection>x</ide_selection>" },
						],
					},
				}),
			),
		).toEqual([]);
	});

	it("treats command tags as a command only at the start", () => {
		const q = "why does <command-name>/model</command-name> parse wrong?";
		expect(userEntries(rec({ message: { content: q } }))[0]).toMatchObject({
			kind: "prompt",
			text: q,
		});
		expect(
			userEntries(
				rec({
					message: {
						content:
							"<command-message>model</command-message>\n<command-name>/model</command-name>",
					},
				}),
			)[0],
		).toMatchObject({ kind: "command", name: "/model" });
	});
});

describe("export", () => {
	it("keeps inline subagent records out of the main conversation", async () => {
		const dir = copyFixtures();
		fs.appendFileSync(
			path.join(dir, "projects", "C--Users-dev-beta", `${SID_B}.jsonl`),
			line(
				rec({
					uuid: "side-1",
					sessionId: SID_B,
					isSidechain: true,
					message: { content: "Subagent task prompt" },
				}),
			),
		);
		const { text } = await runSessionsExport(SID_B, { claudeDir: dir });
		expect(text).not.toContain("Subagent task prompt");
	});
});

const fts = hasFullTextSearch();

describe.skipIf(!fts)("record uuids repeated in another session", () => {
	it("count for both sessions, in the usage index and the search index", async () => {
		const dir = copyFixtures();
		const fork = "33333333-3333-4333-8333-333333333333";
		// A fork repeats session A's first prompt record (same uuid) under its own id.
		const src = fs.readFileSync(
			path.join(dir, "projects", "-home-dev-alpha", `${SID_A}.jsonl`),
			"utf8",
		);
		const first = JSON.parse(
			src.split("\n").find((l) => l.includes("flaky login")) as string,
		);
		fs.writeFileSync(
			path.join(dir, "projects", "-home-dev-alpha", `${fork}.jsonl`),
			line({ ...first, sessionId: fork }),
		);
		const db = openDb(
			path.join(process.env.CCTAB_CACHE_DIR as string, "index.sqlite"),
		);
		await updateIndex(db, discoverLogFiles(dir));
		const counts = Object.fromEntries(
			listSessions(db).map((s) => [s.id, s.prompts]),
		);
		expect(counts[SID_A]).toBe(2);
		expect(counts[fork]).toBe(1);
		const sdb = openSearchDb(searchDbPath(dir));
		await updateSearchIndex(sdb, discoverLogFiles(dir));
		expect(
			new Set(searchMessages(sdb, "flaky").map((h) => h.sessionId)),
		).toEqual(new Set([SID_A, fork]));
		sdb.close();
		db.close();
	});
});

describe.skipIf(!fts)("search", () => {
	it("applies --project before the result cap", async () => {
		const dir = copyFixtures();
		// 1,100 matching messages in project alpha would fill the cap before any beta match.
		const many = Array.from({ length: 1100 }, (_, i) =>
			line(
				rec({
					uuid: `bulk-${i}`,
					sessionId: SID_A,
					cwd: "/home/dev/alpha",
					message: { content: `pricing note ${i}` },
				}),
			),
		).join("");
		fs.appendFileSync(
			path.join(dir, "projects", "-home-dev-alpha", `${SID_A}.jsonl`),
			many,
		);
		const json = JSON.parse(
			await runSessionsSearch(
				"pricing",
				{ claudeDir: dir, project: "beta", json: true },
				new Date("2026-12-10T12:00:00Z"),
				100,
			),
		);
		expect(json.sessions.map((s: { id: string }) => s.id)).toEqual([SID_B]);
	});

	it("never stores or prints control characters", async () => {
		const dir = copyFixtures();
		fs.appendFileSync(
			path.join(dir, "projects", "C--Users-dev-beta", `${SID_B}.jsonl`),
			line(
				rec({
					uuid: "esc-1",
					sessionId: SID_B,
					message: {
						content: "evil \u001b]52;c;AAAA\u0007 payload \u0001x\u0002",
					},
				}),
			),
		);
		const out = await runSessionsSearch(
			"payload",
			{ claudeDir: dir },
			new Date("2026-12-10T12:00:00Z"),
			200,
		);
		expect(out).toContain("payload");
		expect(out).not.toContain("\u001b");
		expect(out).not.toContain("\u0007");
		expect(stripControl("a\tb\nc\u001b[2Jd\u009be")).toBe("a\tb\nc[2Jde");
	});

	it("removes deleted text from the file itself", async () => {
		const dir = copyFixtures();
		const dbPath = searchDbPath(dir);
		const sdb = openSearchDb(dbPath);
		await updateSearchIndex(sdb, discoverLogFiles(dir));
		fs.rmSync(
			path.join(dir, "projects", "C--Users-dev-beta", `${SID_B}.jsonl`),
		);
		await updateSearchIndex(sdb, discoverLogFiles(dir));
		sdb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		sdb.close();
		expect(fs.readFileSync(dbPath).includes(Buffer.from("café pricing"))).toBe(
			false,
		);
	});
});

describe("resume", () => {
	it("refuses a session id that isn't a UUID (it would reach cmd.exe)", async () => {
		const dir = copyFixtures();
		const project = tmp();
		fs.writeFileSync(
			path.join(dir, "projects", "-home-dev-alpha", "x.jsonl"),
			line(
				rec({
					uuid: "bad-1",
					sessionId: "x & calc",
					cwd: project,
					timestamp: "2027-01-01T00:00:00Z",
					message: { content: "hello there" },
				}),
			),
		);
		await expect(planResume("last", { claudeDir: dir })).rejects.toThrow(
			/Not a Claude Code session id/,
		);
		// show still works for it
		expect(await runSessionsShow("last", { claudeDir: dir })).toContain(
			"x & calc",
		);
	});
});
