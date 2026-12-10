// `cctab run --list` and `cctab run --clean`.
import fs from "node:fs";
import path from "node:path";
import { listWorktrees, type Worktree } from "../core/git.js";
import {
	cleanVerdict,
	displayPath,
	forgetRun,
	isAlive,
	type Run,
	type RunItem,
	readRuns,
	removeWorktree,
	saveRun,
	type Verdict,
} from "../core/runs.js";
import { c as pc } from "../utils/colors.js";
import { formatCost, stripControl, truncate } from "../utils/format.js";
import { ask } from "./doctor-fix.js";
import { UserError } from "./shared.js";

type Out = NodeJS.WritableStream;

export function listRuns(out: Out, json = false): void {
	const runs = readRuns().sort((a, b) => b.createdAt - a.createdAt);
	if (json) {
		out.write(`${JSON.stringify({ runs }, null, 2)}\n`);
		return;
	}
	if (runs.length === 0) {
		out.write('No runs yet. Start one with: cctab run "<task>"\n');
		return;
	}
	for (const r of runs) {
		const total = r.items.reduce((a, i) => a + i.costUSD, 0);
		const live =
			isAlive(r.pid) &&
			r.items.some((i) => i.status === "running" || i.status === "starting");
		out.write(
			`${pc.bold(r.id)}  ${new Date(r.createdAt).toISOString().slice(0, 16).replace("T", " ")}  ${formatCost(total)}  ${live ? pc.cyan("running") : ""}\n`,
		);
		out.write(`  ${truncate(stripControl(r.task).replace(/\s+/g, " "), 90)}\n`);
		out.write(`  ${pc.dim(r.repo)}\n`);
		for (const i of r.items)
			out.write(
				`    #${i.n} ${i.status.padEnd(11)} ${formatCost(i.costUSD).padStart(7)}  ${pc.dim(i.branch)}\n`,
			);
	}
}

interface Planned {
	run: Run;
	item: RunItem;
	verdict: Verdict;
}

function plan(): Planned[] {
	const out: Planned[] = [];
	for (const run of readRuns()) {
		let wts: Worktree[] | null = null;
		let error: string | null = null;
		if (fs.existsSync(run.repo)) {
			try {
				wts = listWorktrees(run.repo);
			} catch (err) {
				error = (err as Error).message.split("\n")[0] ?? "git error";
			}
		} else error = "the repository is gone";
		for (const item of run.items) {
			const verdict: Verdict = wts
				? cleanVerdict(run, item, wts)
				: { action: "keep", reason: `can't check: ${error}` };
			out.push({ run, item, verdict });
		}
	}
	return out;
}

export async function cleanRuns(out: Out, yes = false): Promise<void> {
	const items = plan();
	const remove = items.filter((p) => p.verdict.action === "remove");
	const forget = items.filter((p) => p.verdict.action === "forget");
	const keep = items.filter((p) => p.verdict.action === "keep");
	if (items.length === 0) {
		out.write("Nothing to clean: cctab hasn't started any runs.\n");
		return;
	}
	if (remove.length > 0) {
		out.write(
			`${pc.bold("Remove")} (finished, nothing uncommitted, nothing unmerged):\n`,
		);
		for (const p of remove)
			out.write(`  ${displayPath(p.item.path)}  ${pc.dim(p.item.branch)}\n`);
	}
	if (keep.length > 0) {
		out.write(`${pc.bold("Keep")}:\n`);
		for (const p of keep)
			out.write(
				`  ${displayPath(p.item.path)}  ${pc.dim(p.verdict.action === "keep" ? p.verdict.reason : "")}\n`,
			);
	}
	if (remove.length > 0 && !yes) {
		if (!process.stdin.isTTY)
			throw new UserError("Add --yes to clean without a prompt.");
		if (
			!(await ask(
				`Remove ${remove.length} worktree${remove.length === 1 ? "" : "s"} and their branches?`,
			))
		) {
			out.write("Nothing removed.\n");
			return;
		}
	}
	const gone = new Set<RunItem>(forget.map((p) => p.item));
	for (const p of remove) {
		if (p.verdict.action !== "remove") continue;
		try {
			const branchGone = removeWorktree(p.run, p.item, p.verdict.staleLock);
			gone.add(p.item);
			out.write(
				`${pc.green("✓")} removed ${displayPath(p.item.path)}${branchGone ? "" : pc.dim(` (branch ${p.item.branch} kept: git says it isn't merged)`)}\n`,
			);
		} catch (err) {
			// git refused (something changed since the check): leave it exactly as it is.
			out.write(
				`${pc.yellow("!")} kept ${displayPath(p.item.path)}: ${(err as Error).message.split("\n")[0]}\n`,
			);
		}
	}
	// Forget what is gone; drop empty runs and the empty <repo>.cctab folder.
	for (const run of readRuns()) {
		const left = run.items.filter(
			(i) => ![...gone].some((g) => g.path === i.path && g.branch === i.branch),
		);
		if (left.length === run.items.length) continue;
		if (left.length === 0) forgetRun(run.id);
		else saveRun({ ...run, items: left });
		try {
			fs.rmdirSync(
				path.join(path.dirname(run.repo), `${path.basename(run.repo)}.cctab`),
			);
		} catch {
			// Not empty, or already gone.
		}
	}
	if (remove.length === 0) out.write("Nothing to remove.\n");
}
