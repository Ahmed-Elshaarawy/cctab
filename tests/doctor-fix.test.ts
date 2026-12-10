import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	applyChanges,
	planFixes,
	runFix,
	runUndo,
} from "../src/commands/doctor-fix.js";
import type { Suggestion } from "../src/core/doctor.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-fix-"));

beforeEach(() => {
	process.env.CCTAB_CONFIG_DIR = tmp();
});

const plugin: Suggestion = {
	source: { kind: "plugin", name: "big" },
	tokens: 2000,
	uses: 0,
	reason: "unused",
	fix: { kind: "disable-plugin", key: "big@market" },
};
const skills: Suggestion = {
	source: { kind: "standalone", name: "your skills and agents" },
	tokens: 500,
	uses: 0,
	reason: "unused",
	fix: { kind: "skills-off", skills: ["notes", "draft"] },
};
const manual: Suggestion = {
	source: { kind: "mcp", name: "srv" },
	tokens: 900,
	uses: 0,
	reason: "unused",
	fix: { kind: "manual", how: "use /mcp" },
};

function settingsDir(settings: object, indent = "\t") {
	const dir = tmp();
	fs.writeFileSync(
		path.join(dir, "settings.json"),
		`${JSON.stringify(settings, null, indent)}\n`,
	);
	return dir;
}
const read = (dir: string) =>
	JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
const quiet = () => {};

describe("planFixes / applyChanges", () => {
	it("plans only settings.json changes that change something", () => {
		const groups = planFixes([plugin, skills, manual], {
			enabledPlugins: { "big@market": true },
			skillOverrides: { draft: "off" },
		});
		expect(groups.map((g) => g.title)).toEqual([
			"Disable plugin big",
			"Hide 1 unused skill of yours",
		]);
		expect(groups[1]?.changes).toEqual([
			{
				section: "skillOverrides",
				key: "notes",
				before: undefined,
				after: "off",
			},
		]);
	});

	it("keeps other keys and their order, and can go back", () => {
		const before = {
			theme: "dark",
			enabledPlugins: { a: true, "big@market": true },
			hooks: {},
		};
		const [g] = planFixes([plugin], before);
		const after = applyChanges(before, g?.changes ?? []);
		expect(Object.keys(after)).toEqual(["theme", "enabledPlugins", "hooks"]);
		expect(after.enabledPlugins).toEqual({ a: true, "big@market": false });
		expect(applyChanges(after, g?.changes ?? [], "before")).toEqual(before);
		// A section that didn't exist is created, and removed again on undo.
		const [s] = planFixes([skills], {});
		const added = applyChanges({}, s?.changes ?? []);
		expect(added).toEqual({ skillOverrides: { notes: "off", draft: "off" } });
		expect(applyChanges(added, s?.changes ?? [], "before")).toEqual({});
	});
});

describe("runFix / runUndo", () => {
	it("applies what you confirm, backs up, and undoes exactly that", async () => {
		const dir = settingsDir({
			enabledPlugins: { "big@market": true },
			model: "opus",
		});
		const original = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
		const answers = [false, true]; // no to the plugin, yes to the skills
		const changed = await runFix(dir, [plugin, skills, manual], {
			out: quiet,
			confirm: async () => answers.shift() ?? false,
		});
		expect(changed.map((c) => c.key)).toEqual(["notes", "draft"]);
		expect(read(dir)).toEqual({
			enabledPlugins: { "big@market": true },
			model: "opus",
			skillOverrides: { notes: "off", draft: "off" },
		});
		expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toContain(
			'\t"model"',
		); // indentation kept
		const backups = fs
			.readdirSync(dir)
			.filter((f) => f.includes("cctab-backup"));
		expect(backups).toHaveLength(1);
		expect(fs.readFileSync(path.join(dir, backups[0] as string), "utf8")).toBe(
			original,
		);

		runUndo(quiet);
		expect(read(dir)).toEqual({
			enabledPlugins: { "big@market": true },
			model: "opus",
		});
		const lines: string[] = [];
		runUndo((s) => lines.push(s));
		expect(lines.join("")).toMatch(/Nothing to undo/);
	});

	it("with --yes applies everything; undo leaves keys you changed since", async () => {
		const dir = settingsDir({ enabledPlugins: { "big@market": true } });
		await runFix(dir, [plugin, skills], { yes: true, out: quiet });
		expect(read(dir).enabledPlugins["big@market"]).toBe(false);
		// You turn the plugin back on yourself, then undo.
		const s = read(dir);
		s.enabledPlugins["big@market"] = true;
		s.skillOverrides.notes = "name-only";
		fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(s));
		const lines: string[] = [];
		const restored = runUndo((x) => lines.push(x));
		expect(restored.map((c) => c.key)).toEqual(["draft"]);
		expect(read(dir).skillOverrides).toEqual({ notes: "name-only" });
		expect(lines.join("")).toMatch(/Left skillOverrides\["notes"\] alone/);
	});

	it("does nothing for manual-only suggestions or a broken settings.json", async () => {
		const dir = settingsDir({});
		const lines: string[] = [];
		expect(
			await runFix(dir, [manual], { yes: true, out: (s) => lines.push(s) }),
		).toEqual([]);
		expect(lines.join("")).toMatch(/need \/mcp or \/plugin/);
		fs.writeFileSync(path.join(dir, "settings.json"), "{ broken");
		await expect(
			runFix(dir, [plugin], { yes: true, out: quiet }),
		).rejects.toThrow(/not valid JSON/);
	});
});
