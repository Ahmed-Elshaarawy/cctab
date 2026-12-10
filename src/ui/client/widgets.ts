import { ApiError } from "./api.js";
import { fill, h } from "./dom.js";

/** A command with a Copy button: the dashboard never runs anything itself. */
export function copyCommand(command: string, label?: string): HTMLElement {
	const button = h("button", { class: "ghost", type: "button" }, "Copy");
	button.addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(command);
			button.textContent = "Copied";
		} catch {
			// No clipboard access: select the text so Ctrl+C works.
			const range = document.createRange();
			range.selectNodeContents(code);
			getSelection()?.removeAllRanges();
			getSelection()?.addRange(range);
			button.textContent = "Press Ctrl+C";
		}
		setTimeout(() => {
			button.textContent = "Copy";
		}, 1600);
	});
	const code = h("code", {}, command);
	return h(
		"div",
		{ class: "copy" },
		label ? h("span", { class: "muted" }, label) : null,
		code,
		button,
	);
}

/** Splits text on the search index's \u0001 … \u0002 match markers into text and <mark> nodes. */
export function highlighted(text: string): Node[] {
	const out: Node[] = [];
	for (const part of text.split("\u0001")) {
		const [hit, rest] = part.includes("\u0002")
			? part.split("\u0002", 2)
			: [null, part];
		if (hit) out.push(h("mark", {}, hit));
		if (rest) out.push(document.createTextNode(rest));
	}
	return out;
}

export function empty(text: string): HTMLElement {
	return h("div", { class: "empty muted" }, text);
}

/** Replaces a view with an error (for re-renders after a filter change). */
export function showError(root: HTMLElement, err: unknown): void {
	root.classList.remove("loading");
	fill(
		root,
		h(
			"div",
			{ class: "error", role: "alert" },
			err instanceof ApiError
				? err.message
				: "Something went wrong. See the terminal where cctab ui runs.",
		),
	);
}
