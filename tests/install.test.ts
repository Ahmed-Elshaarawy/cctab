import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { planInstall, planUninstall } from "../src/commands/statusline.js";
import {
	backupSettings,
	isCctabStatusLine,
	isEphemeralInstall,
	SettingsError,
	statusLineCommand,
	statusLineDiff,
} from "../src/statusline/settings.js";
import { normalizeConfig, readConfig } from "../src/utils/config.js";

const tmpFile = (content?: string) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cctab-inst-"));
	const file = path.join(dir, "settings.json");
	if (content !== undefined) fs.writeFileSync(file, content);
	return file;
};

const CMD = statusLineCommand(
	"C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\cctab\\dist\\statusline.js",
);

describe("ownership", () => {
	it("recognizes the exact command cctab installed, even outside a cctab folder", () => {
		const dev = {
			type: "command",
			command: 'node "D:/src/checkout/dist/statusline.js"',
		};
		expect(isCctabStatusLine(dev)).toBe(false);
		expect(isCctabStatusLine(dev, dev.command)).toBe(true);
	});
});

describe("statusLineCommand", () => {
	it("uses forward slashes and quotes the path", () => {
		expect(CMD).toBe(
			'node "C:/Users/me/AppData/Roaming/npm/node_modules/cctab/dist/statusline.js"',
		);
		expect(isCctabStatusLine({ type: "command", command: CMD })).toBe(true);
		expect(
			isCctabStatusLine({
				type: "command",
				command: "~/.claude/statusline.sh",
			}),
		).toBe(false);
	});

	it("detects temporary npx / dlx installs", () => {
		expect(
			isEphemeralInstall(
				"/home/u/.npm/_npx/abc123/node_modules/cctab/dist/statusline.js",
			),
		).toBe(true);
		expect(
			isEphemeralInstall(
				"C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\1\\node_modules\\cctab\\dist\\statusline.js",
			),
		).toBe(true);
		expect(
			isEphemeralInstall(
				"/usr/local/lib/node_modules/cctab/dist/statusline.js",
			),
		).toBe(false);
	});
});

describe("planInstall", () => {
	it("adds statusLine and leaves every other setting untouched, keeping indentation", () => {
		const original =
			'{\n\t"model": "opus",\n\t"permissions": {\n\t\t"allow": ["Bash(ls)"]\n\t},\n\t"hooks": {}\n}\n';
		const file = tmpFile(original);
		const plan = planInstall(file, CMD);
		const next = JSON.parse(plan.content);
		expect(next).toEqual({
			...JSON.parse(original),
			statusLine: { type: "command", command: CMD, padding: 0 },
		});
		expect(Object.keys(next)).toEqual([
			"model",
			"permissions",
			"hooks",
			"statusLine",
		]);
		expect(plan.content).toContain('\n\t"model"');
		expect(plan.content.endsWith("}\n")).toBe(true);
		expect(fs.readFileSync(file, "utf8")).toBe(original); // planning never writes
	});

	it("replaces an existing statusLine in place and reports what it replaces", () => {
		const file = tmpFile(
			'{"a":1,"statusLine":{"type":"command","command":"mine.sh"},"b":2}',
		);
		const plan = planInstall(file, CMD);
		expect(plan.before).toEqual({ type: "command", command: "mine.sh" });
		expect(Object.keys(JSON.parse(plan.content))).toEqual([
			"a",
			"statusLine",
			"b",
		]);
	});

	it("creates settings when the file does not exist", () => {
		const plan = planInstall(tmpFile(), CMD);
		expect(plan.exists).toBe(false);
		expect(JSON.parse(plan.content)).toEqual({
			statusLine: { type: "command", command: CMD, padding: 0 },
		});
	});

	it("refuses to touch invalid JSON", () => {
		expect(() => planInstall(tmpFile('{"a": 1,,}'), CMD)).toThrow(
			SettingsError,
		);
		expect(() => planInstall(tmpFile("[1,2]"), CMD)).toThrow(SettingsError);
	});
});

describe("planUninstall", () => {
	it("restores the previous statusLine when there was one", () => {
		const prev = { type: "command", command: "mine.sh" };
		const file = tmpFile(
			JSON.stringify({ a: 1, statusLine: { type: "command", command: CMD } }),
		);
		expect(JSON.parse(planUninstall(file, prev).content)).toEqual({
			a: 1,
			statusLine: prev,
		});
	});

	it("removes the key when there was nothing before", () => {
		const file = tmpFile(
			JSON.stringify({ a: 1, statusLine: { type: "command", command: CMD } }),
		);
		expect(JSON.parse(planUninstall(file, undefined).content)).toEqual({
			a: 1,
		});
	});
});

describe("backups and diffs", () => {
	it("backs up the exact original bytes", () => {
		const file = tmpFile('{ "weird":   "spacing" }');
		const backup = backupSettings(file, new Date(2026, 11, 10, 9, 5, 7));
		expect(backup).toBe(`${file}.cctab-backup-20261210-090507`);
		expect(fs.readFileSync(backup as string, "utf8")).toBe(
			'{ "weird":   "spacing" }',
		);
		expect(backupSettings(tmpFile())).toBeNull();
	});

	it("shows removed and added lines", () => {
		expect(statusLineDiff({ command: "old" }, { command: "new" })).toEqual([
			'- "statusLine": {',
			'-   "command": "old"',
			"- }",
			'+ "statusLine": {',
			'+   "command": "new"',
			"+ }",
		]);
	});
});

describe("config", () => {
	it("falls back to defaults for invalid values and keeps valid ones", () => {
		const c = normalizeConfig({
			statusline: {
				theme: "nope",
				segments: { branch: false, model: "yes" },
				dailyBudget: -5,
			},
		});
		expect(c.statusline.theme).toBe("minimal");
		expect(c.statusline.segments.branch).toBe(false);
		expect(c.statusline.segments.model).toBe(true);
		expect(c.statusline.dailyBudget).toBeNull();
	});

	it("never throws on a broken file", () => {
		expect(readConfig(tmpFile("{oops")).statusline.theme).toBe("minimal");
	});
});
