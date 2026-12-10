// `cctab ui`: a read-only dashboard on 127.0.0.1. The API serves the CLI's own --json output,
// so the page and the commands can never disagree. Nothing here writes files or settings.
//
// Security: only 127.0.0.1 is bound; the Host header must name it (stops DNS rebinding); every
// /api call needs this run's random token in a header, which a page on another site can't send
// (it would need a CORS preflight we never answer); a strict CSP forbids inline and foreign script.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../commands/doctor.js";
import { runSessionsList } from "../commands/sessions.js";
import { runSessionsExport } from "../commands/sessions-export.js";
import { runSessionsSearch } from "../commands/sessions-search.js";
import { runSessionsShow } from "../commands/sessions-show.js";
import { UserError } from "../commands/shared.js";
import { runUsage } from "../commands/usage.js";

export interface UiServerOptions {
	claudeDir?: string;
	/** 0 = any free port. */
	port?: number;
	/** Folder with app.js and app.css (default: dist/ui next to the CLI). */
	assetsDir?: string;
	/** Fixed token for tests; random otherwise. */
	token?: string;
}

export interface UiServer {
	url: string;
	port: number;
	token: string;
	close(): Promise<void>;
}

export const TOKEN_HEADER = "x-cctab-token";

const SECURITY_HEADERS: Record<string, string> = {
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
	"Cross-Origin-Resource-Policy": "same-origin",
	"Cache-Control": "no-store",
};

const INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>cctab</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<noscript>The cctab dashboard needs JavaScript.</noscript>
</body>
</html>
`;

const ASSETS: Record<string, string> = {
	"/app.js": "text/javascript; charset=utf-8",
	"/app.css": "text/css; charset=utf-8",
};

const defaultAssetsDir = () =>
	path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");

type Query = URLSearchParams;
const opt = (q: Query, k: string) => q.get(k) || undefined;

/** One handler per API route: query string in, JSON text out. */
export function apiRoutes(
	claudeDir: string | undefined,
): Record<string, (q: Query) => Promise<string>> {
	const base = { claudeDir, json: true as const };
	const ref = (q: Query) => {
		const r = q.get("ref");
		if (!r) throw new UserError("ref is required.");
		return r;
	};
	return {
		"/api/usage": (q) =>
			runUsage({
				...base,
				by: opt(q, "by"),
				since: opt(q, "since"),
				until: opt(q, "until"),
				project: opt(q, "project"),
				// The page's project picker sends exact paths.
				projectExact: true,
			}),
		"/api/sessions": (q) =>
			runSessionsList({
				...base,
				since: opt(q, "since"),
				until: opt(q, "until"),
				project: opt(q, "project"),
				limit: opt(q, "limit"),
				sort: opt(q, "sort"),
			}),
		"/api/session": (q) => runSessionsShow(ref(q), base),
		// Never `output`: the dashboard doesn't write files.
		"/api/conversation": async (q) =>
			(await runSessionsExport(ref(q), { ...base, format: "json" })).text,
		"/api/search": (q) => {
			const words = q.get("q")?.trim();
			if (!words) throw new UserError("q is required.");
			return runSessionsSearch(words, {
				...base,
				project: opt(q, "project"),
				since: opt(q, "since"),
				until: opt(q, "until"),
				limit: opt(q, "limit"),
				rawMarks: true,
			});
		},
		"/api/doctor": (q) => runDoctor({ ...base, days: opt(q, "days") }),
	};
}

/** Only this server's own address (browsers leave out ":80" on port 80). Blocks DNS rebinding. */
export function allowedHost(host: string | undefined, port: number): boolean {
	const names = ["127.0.0.1", "localhost"];
	const ok = names.map((n) => `${n}:${port}`);
	if (port === 80) ok.push(...names);
	return host !== undefined && ok.includes(host);
}

function tokensMatch(given: string | string[] | undefined, token: string) {
	if (typeof given !== "string" || given.length !== token.length) return false;
	return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

export async function startUiServer(
	opts: UiServerOptions = {},
): Promise<UiServer> {
	const token = opts.token ?? crypto.randomBytes(24).toString("hex");
	const assetsDir = opts.assetsDir ?? defaultAssetsDir();
	const routes = apiRoutes(opts.claudeDir);
	// One request at a time: they share the index, and a burst triggers a single update.
	let queue: Promise<unknown> = Promise.resolve();
	let port = 0;

	const server = http.createServer((req, res) => {
		const send = (status: number, type: string, body: string | Buffer) => {
			res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type });
			res.end(req.method === "HEAD" ? undefined : body);
		};
		const json = (status: number, body: unknown) =>
			send(status, "application/json; charset=utf-8", JSON.stringify(body));

		if (req.method !== "GET" && req.method !== "HEAD") {
			res.setHeader("Allow", "GET, HEAD");
			return json(405, { error: "The dashboard is read-only." });
		}
		const host = req.headers.host;
		if (!allowedHost(host, port))
			return json(403, { error: "Unexpected host." });

		const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
		if (url.pathname === "/")
			return send(200, "text/html; charset=utf-8", INDEX_HTML);
		const asset = ASSETS[url.pathname];
		if (asset) {
			const file = path.join(assetsDir, url.pathname.slice(1));
			if (!fs.existsSync(file))
				return json(404, { error: "Run pnpm build first." });
			return send(200, asset, fs.readFileSync(file));
		}
		const route = routes[url.pathname];
		if (!route) return json(404, { error: "Not found." });
		if (!tokensMatch(req.headers[TOKEN_HEADER], token))
			return json(401, { error: "Missing or wrong token." });

		queue = queue
			.then(() => route(url.searchParams))
			.then(
				(body) => send(200, "application/json; charset=utf-8", body),
				(err: unknown) => {
					if (err instanceof UserError) json(400, { error: err.message });
					else {
						process.stderr.write(
							`cctab ui: ${(err as Error)?.stack ?? String(err)}\n`,
						);
						json(500, { error: "Something went wrong; see the terminal." });
					}
				},
			);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	port = typeof address === "object" && address ? address.port : 0;
	return {
		url: `http://127.0.0.1:${port}/?t=${token}`,
		port,
		token,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
