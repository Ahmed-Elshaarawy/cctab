import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runSessionsList } from "../src/commands/sessions.js";
import { openDb } from "../src/core/db.js";
import { discoverLogFiles } from "../src/core/discover.js";
import { updateIndex } from "../src/core/indexer.js";
import {
	listSessions,
	resolveSession,
	SessionLookupError,
	sessionFiles,
	sessionModels,
} from "../src/core/sessions.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-sess-"));

beforeEach(() => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
});

async function indexed(claudeDir = FIXTURE_CLAUDE_DIR) {
	const db = openDb(
		path.join(process.env.CCTAB_CACHE_DIR as string, "index.sqlite"),
	);
	await updateIndex(db, discoverLogFiles(claudeDir));
	return db;
}

describe("listSessions", () => {
	it("summarizes each session from responses, prompts, titles, and files", async () => {
		const db = await indexed();
		const [b, a] = listSessions(db);
		expect(b).toMatchObject({
			id: SID_B,
			title: null,
			project: "C:\\Users\\dev\\beta",
			prompts: 1,
			responses: 3,
			unknownCostEvents: 1,
			subagents: 0,
		});
		expect(a).toMatchObject({
			id: SID_A,
			title: "Fixture session alpha",
			project: "/home/dev/alpha",
			branch: "main",
			prompts: 2, // the typed prompts; commands, tool output, injected text don't count
			responses: 4, // A1, A2, and the subagent's S1, S2
			subagents: 1,
			firstActive: Date.parse("2026-11-30T23:50:00.000Z"),
		});
		expect(a?.cost).toBeCloseTo(0.23551, 10);
		expect(a?.backgroundCost).toBeCloseTo(0.01, 10);
	});

	it("filters by activity range and project, sorts by cost", async () => {
		const db = await indexed();
		const dec3 = Date.parse("2026-12-03T00:00:00Z");
		expect(listSessions(db, { from: dec3 }).map((s) => s.id)).toEqual([SID_B]);
		expect(listSessions(db, { to: dec3 }).map((s) => s.id)).toEqual([SID_A]);
		expect(listSessions(db, { project: "ALPHA" }).map((s) => s.id)).toEqual([
			SID_A,
		]);
		expect(listSessions(db, { sort: "cost" }).map((s) => s.id)).toEqual([
			SID_A,
			SID_B,
		]);
		expect(listSessions(db, { ids: [] })).toEqual([]);
	});

	it("lists files and per-model cost for a session", async () => {
		const db = await indexed();
		expect(sessionFiles(db, SID_A).map((f) => f.isSubagent)).toEqual([
			false,
			true,
		]);
		const models = sessionModels(db, SID_A);
		expect(models.map((m) => m.model)).toEqual([
			"claude-opus-5-5",
			"claude-haiku-5-5",
		]);
		expect(models[1]?.cost).toBeCloseTo(0.09545 + 0.01, 10);
	});
});

describe("session folder", () => {
	it("is where the session started, even if it moved later", async () => {
		const dir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
		fs.appendFileSync(
			path.join(dir, "projects", "-home-dev-alpha", `${SID_A}.jsonl`),
			`${JSON.stringify({ type: "user", uuid: "later", timestamp: "2026-12-01T00:30:00.000Z", sessionId: SID_A, cwd: "/home/dev/zeta", gitBranch: "feature", message: { content: "Now the other repo" } })}\n`,
		);
		const db = await indexed(dir);
		const a = listSessions(db, { ids: [SID_A] })[0];
		expect(a?.project).toBe("/home/dev/alpha");
		expect(a?.branch).toBe("feature"); // the latest branch
		expect(a?.prompts).toBe(3);
	});
});

describe("resolveSession", () => {
	it("accepts last, full ids, prefixes, and title pieces", async () => {
		const db = await indexed();
		expect(resolveSession(db, "last").id).toBe(SID_B);
		expect(resolveSession(db, SID_A).id).toBe(SID_A);
		expect(resolveSession(db, "2222").id).toBe(SID_B);
		expect(resolveSession(db, "  1111111 ").id).toBe(SID_A);
		expect(resolveSession(db, "session ALPHA").id).toBe(SID_A);
	});

	it("explains no match, ambiguous matches, and empty input", async () => {
		const db = await indexed();
		expect(() => resolveSession(db, "nothing-like-this")).toThrow(
			/No session matches/,
		);
		expect(() => resolveSession(db, "")).toThrow(SessionLookupError);
		// Both fixture ids contain "-": a bare "-" prefix of length < 4 is not an id lookup,
		// and no title contains it either.
		expect(() => resolveSession(db, "---")).toThrow(/No session matches/);
	});

	it("lists candidates when a prefix is ambiguous", async () => {
		const dir = path.join(tmp(), "claude");
		fs.cpSync(FIXTURE_CLAUDE_DIR, dir, { recursive: true });
		// A second session whose id shares the first 8 characters with session A.
		const twin = "11111111-9999-4999-8999-999999999999";
		fs.writeFileSync(
			path.join(dir, "projects", "-home-dev-alpha", `${twin}.jsonl`),
			`${JSON.stringify({
				type: "user",
				uuid: "twin-1",
				timestamp: "2026-12-02T00:00:00.000Z",
				sessionId: twin,
				cwd: "/home/dev/alpha",
				message: { role: "user", content: "Another session" },
			})}\n`,
		);
		const db = await indexed(dir);
		try {
			resolveSession(db, "11111111");
			expect.unreachable();
		} catch (err) {
			expect(err).toBeInstanceOf(SessionLookupError);
			expect(
				(err as SessionLookupError).candidates.map((s) => s.id).sort(),
			).toEqual([SID_A, twin]);
		}
		expect(resolveSession(db, "11111111-9").id).toBe(twin);
	});
});

describe("cctab sessions", () => {
	const now = new Date("2026-12-10T12:00:00Z");
	const run = (o = {}) =>
		runSessionsList({ claudeDir: FIXTURE_CLAUDE_DIR, ...o }, now, 120);

	it("lists recent sessions", async () => {
		expect(await run()).toMatchSnapshot();
	});

	it("fits narrow terminals, keeping title, cost, and id", async () => {
		const out = await runSessionsList(
			{ claudeDir: FIXTURE_CLAUDE_DIR },
			now,
			50,
		);
		for (const line of out.split("\n").slice(0, 4))
			expect(line.length).toBeLessThanOrEqual(50);
		expect(out).toContain("11111111");
	});

	it("outputs JSON with null cost when every response's price is unknown", async () => {
		const json = JSON.parse(
			await run({ json: true, limit: "1", sort: "cost" }),
		);
		expect(json.total).toBe(2);
		expect(json.sessions).toHaveLength(1);
		expect(json.sessions[0]).toMatchObject({
			id: SID_A,
			prompts: 2,
			costComplete: true,
		});
	});

	it("rejects bad options", async () => {
		await expect(run({ limit: "0" })).rejects.toThrow(/--limit/);
		await expect(run({ sort: "size" })).rejects.toThrow(/--sort/);
		await expect(run({ since: "nope" })).rejects.toThrow();
	});
});
