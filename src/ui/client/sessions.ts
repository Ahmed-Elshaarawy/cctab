import { ApiError, api } from "./api.js";
import { table } from "./charts.js";
import { type Child, fill, h } from "./dom.js";
import { baseName, dateTime, money, plural } from "./format.js";
import { copyCommand, empty, highlighted } from "./widgets.js";

interface Session {
	id: string;
	title: string | null;
	project: string;
	branch: string | null;
	firstActive: string;
	lastActive: string;
	prompts: number;
	responses: number;
	subagents: number;
	cost: number | null;
	costComplete: boolean;
}
interface Detail extends Session {
	transcriptOnDisk: boolean;
	models: { model: string; responses: number; cost: number | null }[];
	firstPrompt: string | null;
}
type Entry =
	| { kind: "prompt"; text: string; images: number; time: string }
	| { kind: "command"; name: string; args: string; time: string }
	| { kind: "text" | "thinking"; text: string; time: string }
	| { kind: "tool"; name: string; summary: string; time: string }
	| { kind: "interrupted" | "compacted"; time: string };
/** A hit's session fields are missing when the usage index hasn't seen the session yet. */
interface Hit extends Partial<Session> {
	id: string;
	matches: number;
	snippets: {
		role: "you" | "claude";
		subagent: boolean;
		time: string;
		text: string;
	}[];
}

const titleOf = (s: Partial<Session> & { id: string }) =>
	s.title ??
	(s.project
		? `(untitled) ${baseName(s.project)}`
		: `Session ${s.id.slice(0, 8)}`);
const costText = (s: Session) => `${money(s.cost)}${s.costComplete ? "" : "*"}`;

// ── list and search ────────────────────────────────────────────────────────

const state = { filter: "", search: "" };

function sessionTable(sessions: Session[]): HTMLElement {
	if (sessions.length === 0) return empty("No sessions match.");
	return h(
		"div",
		{ class: "table-wrap" },
		table({
			columns: [
				{ label: "Session" },
				{ label: "Project" },
				{ label: "Last active" },
				{ label: "Prompts", numeric: true },
				{ label: "Cost", numeric: true },
			],
			rows: sessions.map((s) => [
				h(
					"a",
					{ class: "link", href: `#session/${encodeURIComponent(s.id)}` },
					titleOf(s),
				),
				h("span", { title: s.project }, baseName(s.project)),
				dateTime(s.lastActive),
				String(s.prompts),
				costText(s),
			]),
		}),
	);
}

function hitList(hits: Hit[], total: number): HTMLElement {
	if (hits.length === 0) return empty("No messages match.");
	return h(
		"div",
		{ class: "hits" },
		h(
			"p",
			{ class: "muted" },
			`${plural(total, "session")} with matching messages.`,
		),
		...hits.map((s) =>
			h(
				"article",
				{ class: "hit-card" },
				h(
					"div",
					{ class: "hit-head" },
					h(
						"a",
						{ class: "link", href: `#session/${encodeURIComponent(s.id)}` },
						titleOf(s),
					),
					h(
						"span",
						{ class: "muted" },
						`${s.project ? `${baseName(s.project)} · ` : ""}${dateTime(s.lastActive ?? null)} · ${`${s.matches} ${s.matches === 1 ? "match" : "matches"}`}`,
					),
				),
				...s.snippets.map((m) =>
					h(
						"div",
						{ class: "snippet" },
						h("span", { class: "who" }, m.role === "you" ? "You" : "Claude"),
						h("span", {}, ...highlighted(m.text)),
					),
				),
			),
		),
	);
}

/** #sessions lists sessions; #sessions/<words> shows a conversation search (back button works). */
export async function sessionsView(
	root: HTMLElement,
	query: string,
): Promise<void> {
	state.search = query;
	const list = await api<{ sessions: Session[] }>("sessions", {
		limit: "1000",
	});
	const results = h("div", {});
	const filterBox = h("input", {
		type: "search",
		placeholder: "Filter by title or folder",
		"aria-label": "Filter sessions by title or folder",
		value: state.filter,
	});
	const searchBox = h("input", {
		type: "search",
		placeholder: "Search what you or Claude said",
		"aria-label": "Search conversations",
		value: state.search,
	});
	const showList = () => {
		const f = state.filter.toLowerCase();
		const shown = f
			? list.sessions.filter((s) =>
					`${s.title ?? ""} ${s.project}`.toLowerCase().includes(f),
				)
			: list.sessions;
		fill(
			results,
			h(
				"p",
				{ class: "muted" },
				`${plural(shown.length, "session")}${f ? " match" : ""}`,
			),
			sessionTable(shown),
		);
	};
	const runSearch = async () => {
		state.search = searchBox.value.trim();
		if (!state.search) return showList();
		root.classList.add("loading");
		try {
			const r = await api<{ sessions: Hit[]; totalSessions: number }>(
				"search",
				{ q: state.search },
			);
			fill(results, hitList(r.sessions, r.totalSessions));
		} catch (err) {
			fill(
				results,
				h(
					"div",
					{ class: "error", role: "alert" },
					err instanceof ApiError ? err.message : "Search failed.",
				),
			);
		} finally {
			root.classList.remove("loading");
		}
	};
	filterBox.addEventListener("input", () => {
		state.filter = filterBox.value;
		state.search = "";
		searchBox.value = "";
		showList();
	});
	const form = h(
		"form",
		{ class: "search-form", role: "search" },
		searchBox,
		h("button", { class: "ghost", type: "submit" }, "Search"),
	);
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		const q = searchBox.value.trim();
		const target = q ? `#sessions/${encodeURIComponent(q)}` : "#sessions";
		if (location.hash === target) void runSearch();
		else location.hash = target;
	});

	fill(
		root,
		h("div", { class: "filters" }, filterBox, form),
		h(
			"p",
			{ class: "muted footnote" },
			"Search reads your transcripts into a local search index (search.sqlite in cctab's cache) on first use. Remove it with: cctab sessions search --clear",
		),
		h("section", { class: "card" }, results),
	);
	if (state.search) await runSearch();
	else showList();
}

// ── one session ────────────────────────────────────────────────────────────

/** Consecutive tool calls collapse into one expandable line. */
function conversation(entries: Entry[]): HTMLElement {
	const box = h("div", { class: "conversation" });
	const blocks: Child[] = [];
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i] as Entry;
		if (e.kind === "tool") {
			const tools: Extract<Entry, { kind: "tool" }>[] = [];
			while (entries[i]?.kind === "tool")
				tools.push(entries[i++] as Extract<Entry, { kind: "tool" }>);
			i--;
			const names = [...new Set(tools.map((t) => t.name))].join(", ");
			blocks.push(
				h(
					"details",
					{ class: "tools" },
					h("summary", {}, `${plural(tools.length, "tool call")}: ${names}`),
					...tools.map((t) =>
						h(
							"div",
							{ class: "tool" },
							h("strong", {}, t.name),
							t.summary ? ` ${t.summary}` : "",
						),
					),
				),
			);
		} else if (e.kind === "prompt")
			blocks.push(
				h(
					"div",
					{ class: "msg you" },
					h(
						"div",
						{ class: "who" },
						"You",
						h("span", { class: "muted" }, dateTime(e.time)),
					),
					h(
						"div",
						{ class: "text" },
						e.text,
						e.images
							? h("span", { class: "muted" }, ` [${plural(e.images, "image")}]`)
							: null,
					),
				),
			);
		else if (e.kind === "text")
			blocks.push(
				h(
					"div",
					{ class: "msg claude" },
					h("div", { class: "who" }, "Claude"),
					h("div", { class: "text" }, e.text),
				),
			);
		else if (e.kind === "command")
			blocks.push(
				h(
					"div",
					{ class: "event" },
					h("code", {}, `${e.name}${e.args ? ` ${e.args}` : ""}`),
				),
			);
		else if (e.kind === "interrupted")
			blocks.push(h("div", { class: "event muted" }, "Interrupted"));
		else if (e.kind === "compacted")
			blocks.push(h("div", { class: "event muted" }, "Conversation compacted"));
	}
	// Long conversations render in pages so the page stays responsive.
	const PAGE = 300;
	let shown = 0;
	const more = h(
		"button",
		{ class: "ghost more", type: "button" },
		"Show more",
	);
	const next = () => {
		box.append(
			...(blocks.slice(shown, shown + PAGE).filter(Boolean) as Node[]),
		);
		shown += PAGE;
		if (shown < blocks.length) box.append(more);
		else more.remove();
	};
	more.addEventListener("click", () => {
		more.remove();
		next();
	});
	next();
	if (blocks.length === 0)
		box.append(empty("Nothing to show in this transcript."));
	return box;
}

export async function sessionView(
	root: HTMLElement,
	id: string,
): Promise<void> {
	const s = await api<Detail>("session", { ref: id });
	const facts: [string, Child][] = [
		["Project", `${s.project}${s.branch ? ` (${s.branch})` : ""}`],
		["When", `${dateTime(s.firstActive)} → ${dateTime(s.lastActive)}`],
		[
			"Activity",
			`${plural(s.prompts, "prompt")} · ${plural(s.responses, "response")}${s.subagents ? ` · ${plural(s.subagents, "subagent")}` : ""}`,
		],
		["Cost", costText(s)],
		["ID", s.id],
	];
	const convo = h(
		"div",
		{},
		h("p", { class: "muted" }, "Loading the conversation…"),
	);
	fill(
		root,
		h("a", { href: "#sessions", class: "back" }, "← All sessions"),
		h("h1", {}, titleOf(s)),
		h(
			"div",
			{ class: "grid2" },
			h(
				"section",
				{ class: "card" },
				h(
					"dl",
					{ class: "facts" },
					...facts.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]),
				),
			),
			h(
				"section",
				{ class: "card" },
				table({
					columns: [
						{ label: "Model" },
						{ label: "Responses", numeric: true },
						{ label: "Cost", numeric: true },
					],
					rows: s.models.map((m) => [
						m.model,
						String(m.responses),
						money(m.cost),
					]),
				}),
				h(
					"div",
					{ class: "commands" },
					copyCommand(
						`cctab sessions resume ${s.id.slice(0, 8)}`,
						"Reopen in Claude Code",
					),
					copyCommand(
						`cctab sessions export ${s.id} -o session.md`,
						"Save as Markdown",
					),
				),
			),
		),
		h("section", { class: "card" }, h("h2", {}, "Conversation"), convo),
	);
	if (!s.transcriptOnDisk) {
		fill(
			convo,
			empty(
				"Claude Code deleted this transcript (see cleanupPeriodDays); only its usage is kept.",
			),
		);
		return;
	}
	try {
		const c = await api<{ entries: Entry[] }>("conversation", { ref: s.id });
		fill(convo, conversation(c.entries));
	} catch (err) {
		fill(
			convo,
			h(
				"div",
				{ class: "error", role: "alert" },
				err instanceof ApiError
					? err.message
					: "Couldn't read the conversation.",
			),
		);
	}
}
