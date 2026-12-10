import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	mayHoldConversation,
	readTranscript,
	type TranscriptEntry,
	toolSummary,
	userEntries,
} from "../src/core/transcript.js";
import { FIXTURE_CLAUDE_DIR, SID_A, SID_B } from "./helpers.js";

const fileA = path.join(
	FIXTURE_CLAUDE_DIR,
	"projects",
	"-home-dev-alpha",
	`${SID_A}.jsonl`,
);
const subA = path.join(
	FIXTURE_CLAUDE_DIR,
	"projects",
	"-home-dev-alpha",
	SID_A,
	"subagents",
	"agent-aaaa1111.jsonl",
);
const fileB = path.join(
	FIXTURE_CLAUDE_DIR,
	"projects",
	"C--Users-dev-beta",
	`${SID_B}.jsonl`,
);

async function all(file: string): Promise<TranscriptEntry[]> {
	const out: TranscriptEntry[] = [];
	for await (const e of readTranscript(file)) out.push(e);
	return out;
}

const brief = (e: TranscriptEntry) => {
	switch (e.kind) {
		case "prompt":
			return `prompt:${e.text}${e.images ? ` +${e.images} image` : ""}`;
		case "command":
			return `command:${e.name} ${e.args}`.trim();
		case "text":
			return `text:${e.text}`;
		case "thinking":
			return `thinking:${e.text}`;
		case "tool":
			return `tool:${e.name}:${e.summary}`;
		default:
			return e.kind;
	}
};

describe("readTranscript", () => {
	it("reads the conversation in order and leaves out tool output and injected text", async () => {
		expect((await all(fileA)).map(brief)).toEqual([
			"prompt:Please fix the flaky login test in the auth module",
			"thinking:The login test probably races the session timeout.",
			"text:I'll start by reading the login test.",
			"tool:Read:/home/dev/alpha/tests/login.test.ts",
			"command:/model opus",
			"command:! npm test",
			"interrupted",
			"prompt:Here is a screenshot of the failing login test +1 image",
			"text:Fixed: the login test timeout was too short for the session refresh.",
			"compacted",
		]);
	});

	it("marks subagent entries as sidechain", async () => {
		const entries = await all(subA);
		expect(entries.map(brief)).toEqual([
			"prompt:Search the docs for the session timeout setting",
			"text:Found the session timeout setting in config/auth.ts.",
			"tool:WebSearch:session timeout docs",
			"text:[redacted]",
		]);
		expect(entries.every((e) => e.sidechain)).toBe(true);
	});

	it("keeps non-ASCII text intact", async () => {
		expect((await all(fileB)).map(brief)[0]).toBe(
			"prompt:Explain the café pricing table",
		);
	});
});

describe("userEntries", () => {
	const base = { uuid: "u1", timestamp: "2026-12-01T00:00:00Z", type: "user" };

	it("ignores unknown shapes instead of throwing", () => {
		expect(userEntries({ ...base })).toEqual([]);
		expect(userEntries({ ...base, message: { content: 42 } })).toEqual([]);
		expect(
			userEntries({ ...base, message: { content: [null, 5, "x"] } }),
		).toEqual([]);
		expect(
			userEntries({ ...base, timestamp: "nope", message: { content: "hi" } }),
		).toEqual([]);
		expect(
			userEntries({ message: { content: "hi" }, timestamp: base.timestamp }),
		).toEqual([]);
	});

	it("treats a prompt that merely starts with an unknown tag as typed text", () => {
		const [e] = userEntries({
			...base,
			message: { content: "<div> is not centered" },
		});
		expect(e).toMatchObject({ kind: "prompt", text: "<div> is not centered" });
	});
});

describe("helpers", () => {
	it("summarizes tool input by its most telling field, on one line", () => {
		expect(
			toolSummary("Bash", { command: "npm test\nnpm run lint", timeout: 5 }),
		).toBe("npm test");
		expect(toolSummary("Edit", { old_string: "a", file_path: "/x.ts" })).toBe(
			"/x.ts",
		);
		expect(toolSummary("X", { foo: 1, bar: "fallback" })).toBe("fallback");
		expect(toolSummary("X", null)).toBe("");
		expect(toolSummary("Bash", { command: "y".repeat(300) })).toHaveLength(120);
	});

	it("skips tool-result lines without parsing them", () => {
		expect(mayHoldConversation('{"type":"user","toolUseResult":{}}')).toBe(
			false,
		);
		expect(mayHoldConversation('{"type":"user","message":{}}')).toBe(true);
		expect(mayHoldConversation('{"type":"attachment"}')).toBe(false);
	});
});
