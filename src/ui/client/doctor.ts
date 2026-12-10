import { api } from "./api.js";
import { barList, chartCard, hideTip, showTip, type TipRow } from "./charts.js";
import { type Child, fill, h } from "./dom.js";
import { compact, dateTime, plural } from "./format.js";
import { copyCommand, empty, showError } from "./widgets.js";

interface Source {
	kind: string;
	name: string;
}
type Fix =
	| { kind: "disable-plugin"; key: string }
	| { kind: "skills-off"; skills: string[] }
	| { kind: "manual"; how: string };
interface SourceReport {
	source: Source;
	tokens: number;
	items: Record<string, number>;
	uses: number | null;
	fix: Fix | null;
}
interface Suggestion {
	source: Source;
	tokens: number;
	uses: number;
	reason: "unused" | "rarely-used";
	fix: Fix;
}
interface Report {
	session: { id: string | null; cwd: string | null; ts: number | null };
	baselineTokens: number;
	measuredTokens: number;
	sources: SourceReport[];
	suggestions: Suggestion[];
	window: { days: number; sessions: number };
	brokenImports: { file: string; ref: string }[];
}

// Same words as the CLI report.
const KIND: Record<string, string> = {
	plugin: "plugin",
	mcp: "MCP server",
	connector: "connector",
	standalone: "yours",
	"built-in": "Claude Code",
	hook: "hook",
	memory: "memory",
};
const ITEM: Record<string, [string, string]> = {
	skill: ["skill", "skills"],
	agent: ["agent", "agents"],
	tool: ["tool", "tools"],
	instructions: ["instructions", "instructions"],
	hook: ["hook output", "hook outputs"],
	memory: ["file", "files"],
};
const loads = (items: Record<string, number>) =>
	Object.entries(items)
		.map(([k, n]) => {
			const [one, many] = ITEM[k] ?? [k, k];
			return k === "instructions" ? one : `${n} ${n === 1 ? one : many}`;
		})
		.join(" · ");
const used = (s: SourceReport, days: number) =>
	s.uses === null
		? "use not measurable"
		: s.uses === 0
			? `unused in ${days} days`
			: `used ${s.uses}× in ${days} days`;

const state = { days: 30 };

/** The startup total split into what you added and Claude Code itself (tall segmented bar). */
function baselineBar(r: Report): HTMLElement {
	const yours = Math.min(r.measuredTokens, r.baselineTokens);
	const parts = [
		{
			name: "Plugins, MCP servers, skills, agents, hooks, CLAUDE.md (≈)",
			value: yours,
			cls: "seg-yours",
		},
		{
			name: "Claude Code itself (system prompt and built-in tools)",
			value: r.baselineTokens - yours,
			cls: "seg-claude",
		},
	];
	const total = Math.max(1, r.baselineTokens);
	const bar = h("div", {
		class: "segbar",
		role: "img",
		"aria-label": parts
			.map((p) => `${p.name}: ${compact(p.value)} tokens`)
			.join("; "),
	});
	for (const p of parts) {
		if (p.value <= 0) continue;
		const share = Math.round((p.value / total) * 100);
		const seg = h(
			"div",
			{ class: `seg ${p.cls}`, tabindex: 0 },
			share >= 8 ? `${share}%` : "",
		);
		seg.style.flexGrow = String(p.value);
		const rows: TipRow[] = [
			[`${compact(p.value)} tokens`, `${share}% of the startup total`],
		];
		seg.addEventListener("pointerenter", () => showTip(seg, p.name, rows));
		seg.addEventListener("focus", () => showTip(seg, p.name, rows));
		seg.addEventListener("pointerleave", hideTip);
		seg.addEventListener("blur", hideTip);
		bar.append(seg);
	}
	return h(
		"section",
		{ class: "card" },
		h(
			"div",
			{ class: "hero" },
			compact(r.baselineTokens),
			h("span", { class: "hero-unit" }, " tokens"),
		),
		h(
			"p",
			{ class: "muted" },
			"load into every session before your first prompt",
		),
		bar,
		h(
			"ul",
			{ class: "legend" },
			...parts.map((p) =>
				h(
					"li",
					{},
					h("span", { class: `swatch ${p.cls}` }),
					`${p.name}: ${compact(p.value)}`,
				),
			),
		),
	);
}

function fixBlock(fix: Fix): Child {
	if (fix.kind === "manual") return h("p", { class: "how" }, fix.how);
	const what =
		fix.kind === "disable-plugin"
			? `Sets enabledPlugins["${fix.key}"] to false in settings.json.`
			: `Hides ${fix.skills.join(", ")} with skillOverrides "off" in settings.json.`;
	return h(
		"div",
		{},
		h(
			"p",
			{ class: "how" },
			`${what} It asks first, keeps a backup, and cctab doctor --undo reverts it.`,
		),
		copyCommand("cctab doctor --fix"),
	);
}

function suggestions(r: Report): HTMLElement {
	const days = r.window.days;
	const total = r.suggestions.reduce((n, s) => n + s.tokens, 0);
	return h(
		"section",
		{ class: "card" },
		h("h2", {}, "Suggestions"),
		r.suggestions.length === 0
			? empty(
					`Nothing worth trimming: every source above 300 tokens was used in the last ${days} days.`,
				)
			: h(
					"div",
					{},
					h(
						"p",
						{ class: "muted" },
						`Up to ≈${compact(total)} tokens less in every session.`,
					),
					h(
						"ol",
						{ class: "suggestions" },
						...r.suggestions.map((s) =>
							h(
								"li",
								{},
								h(
									"div",
									{ class: "sugg-title" },
									`${s.source.kind === "standalone" ? "Hide your unused skills" : `Disable ${KIND[s.source.kind] ?? s.source.kind} ${s.source.name}`}`,
									h(
										"span",
										{ class: "muted" },
										` ≈${compact(s.tokens)} tokens · ${s.reason === "unused" ? `unused in ${days} days` : `used ${plural(s.uses, "time")} in ${days} days`}`,
									),
								),
								fixBlock(s.fix),
							),
						),
					),
				),
	);
}

export async function doctorView(root: HTMLElement): Promise<void> {
	root.classList.add("loading");
	const r = await api<Report>("doctor", { days: String(state.days) });
	const days = r.window.days;
	const presets = h(
		"div",
		{ class: "segmented", role: "group", "aria-label": "Usage window" },
		...[7, 30, 90].map((d) => {
			const b = h(
				"button",
				{ type: "button", "aria-pressed": String(state.days === d) },
				`${d} days`,
			);
			b.addEventListener("click", () => {
				state.days = d;
				doctorView(root).catch((err) => showError(root, err));
			});
			return b;
		}),
	);
	const where = r.session.cwd
		? r.session.cwd.split(/[\\/]/).filter(Boolean).pop()
		: null;
	fill(
		root,
		h(
			"div",
			{ class: "filters" },
			presets,
			h(
				"span",
				{ class: "muted" },
				`Usage counted over ${plural(r.window.sessions, "session")}`,
			),
		),
		h(
			"p",
			{ class: "muted footnote" },
			`Startup context of your latest session${where ? ` (${where}, ${dateTime(r.session.ts ? new Date(r.session.ts).toISOString() : null)})` : ""}. Tokens per source are estimated from text length; the total is exact.`,
		),
		baselineBar(r),
		suggestions(r),
		chartCard(
			"What loads, by source",
			`Next to how often you used it in the last ${days} days`,
			barList(
				r.sources.map((s) => ({
					label: s.source.name,
					sub: `${KIND[s.source.kind] ?? s.source.kind} · ${loads(s.items)} · ${used(s, days)}`,
					value: s.tokens,
					details: [
						[used(s, days), ""],
						[loads(s.items), ""],
					] as TipRow[],
				})),
				(n) => `${compact(n)} tok`,
				"≈ tokens",
			),
			{
				columns: [
					{ label: "Source" },
					{ label: "Kind" },
					{ label: "≈ Tokens", numeric: true },
					{ label: "Loads" },
					{ label: `Used (${days} d)`, numeric: true },
				],
				rows: r.sources.map((s) => [
					s.source.name,
					KIND[s.source.kind] ?? s.source.kind,
					compact(s.tokens),
					loads(s.items),
					s.uses === null ? "—" : String(s.uses),
				]),
			},
		),
		r.brokenImports.length > 0
			? h(
					"section",
					{ class: "card" },
					h("h2", {}, "Broken @imports in CLAUDE.md"),
					h(
						"ul",
						{},
						...r.brokenImports.map((b) =>
							h("li", {}, h("code", {}, `@${b.ref}`), ` in ${b.file}`),
						),
					),
				)
			: null,
	);
	root.classList.remove("loading");
}
