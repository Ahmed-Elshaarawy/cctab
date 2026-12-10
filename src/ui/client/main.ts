import "./style.css";
import { ApiError } from "./api.js";
import { hideTip } from "./charts.js";
import { costsView } from "./costs.js";
import { fill, h } from "./dom.js";

type View = (root: HTMLElement, arg: string) => Promise<void>;

const TABS: { id: string; label: string; view: View }[] = [
	{ id: "costs", label: "Costs", view: costsView },
	{
		id: "sessions",
		label: "Sessions",
		view: async (root) =>
			fill(root, h("p", { class: "muted" }, "Coming next.")),
	},
	{
		id: "doctor",
		label: "Doctor",
		view: async (root) =>
			fill(root, h("p", { class: "muted" }, "Coming next.")),
	},
];

const nav = h("nav", { class: "tabs", "aria-label": "Sections" });
const main = h("main", { id: "content" });
document.body.append(
	h("header", { class: "top" }, h("div", { class: "brand" }, "cctab"), nav),
	main,
);

let current = 0;
async function route(): Promise<void> {
	hideTip();
	const [id = "costs", ...rest] = location.hash.slice(1).split("/");
	const tab = TABS.find((t) => t.id === id) ?? TABS[0];
	if (!tab) return;
	fill(
		nav,
		...TABS.map((t) =>
			h(
				"a",
				{ href: `#${t.id}`, "aria-current": t === tab ? "page" : undefined },
				t.label,
			),
		),
	);
	const run = ++current;
	const root = h("div", { class: "view" });
	fill(main, root);
	try {
		await tab.view(root, decodeURIComponent(rest.join("/")));
	} catch (err) {
		if (run !== current) return;
		fill(
			main,
			h(
				"div",
				{ class: "error", role: "alert" },
				err instanceof ApiError
					? err.message
					: "Something went wrong. See the terminal where cctab ui runs.",
			),
		);
	}
}
addEventListener("hashchange", () => void route());
void route();
