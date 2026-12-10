// Tiny DOM builders. Text always goes in through text nodes, never innerHTML: session titles,
// prompts, and replies are untrusted and must never become markup.

export type Child = Node | string | number | null | undefined | false;
type Attrs = Record<
	string,
	string | number | boolean | undefined | EventListener
>;

function apply(el: Element, attrs: Attrs, children: Child[]): void {
	for (const [k, v] of Object.entries(attrs)) {
		if (v === undefined || v === false) continue;
		// The page's CSP blocks style attributes: set el.style instead.
		if (k === "style") throw new Error("Use el.style, not a style attribute.");
		if (k.startsWith("on") && typeof v === "function")
			el.addEventListener(k.slice(2), v);
		else el.setAttribute(k, v === true ? "" : String(v));
	}
	for (const c of children) {
		if (c === null || c === undefined || c === false) continue;
		el.append(typeof c === "object" ? c : document.createTextNode(String(c)));
	}
}

export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attrs: Attrs = {},
	...children: Child[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	apply(el, attrs, children);
	return el;
}

const SVG = "http://www.w3.org/2000/svg";
export function s<K extends keyof SVGElementTagNameMap>(
	tag: K,
	attrs: Attrs = {},
	...children: Child[]
): SVGElementTagNameMap[K] {
	const el = document.createElementNS(SVG, tag);
	apply(el, attrs, children);
	return el;
}

/** Replaces an element's children. */
export function fill(el: Element, ...children: Child[]): void {
	el.replaceChildren();
	apply(el, {}, children);
}
