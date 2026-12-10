// The page's only way to the data: GET /api/… with this run's token (from the URL the CLI
// printed). The token is moved into sessionStorage so it doesn't linger in the address bar.

const KEY = "cctab-token";

function token(): string {
	const url = new URL(location.href);
	const t = url.searchParams.get("t");
	if (t) {
		sessionStorage.setItem(KEY, t);
		url.searchParams.delete("t");
		history.replaceState(null, "", url.pathname + url.search + url.hash);
		return t;
	}
	return sessionStorage.getItem(KEY) ?? "";
}
const TOKEN = token();

export class ApiError extends Error {}

export async function api<T>(
	path: string,
	params: Record<string, string | undefined> = {},
): Promise<T> {
	const q = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
	const qs = q.toString();
	let res: Response;
	try {
		res = await fetch(`/api/${path}${qs ? `?${qs}` : ""}`, {
			headers: { "x-cctab-token": TOKEN },
		});
	} catch {
		throw new ApiError(
			"The dashboard server isn't running. Start it again with: cctab ui",
		);
	}
	const body = (await res.json().catch(() => ({}))) as { error?: string };
	if (res.status === 401)
		throw new ApiError(
			"This link is from an earlier run. Open the link cctab ui printed this time.",
		);
	if (!res.ok)
		throw new ApiError(body.error ?? `Request failed (${res.status}).`);
	return body as T;
}
