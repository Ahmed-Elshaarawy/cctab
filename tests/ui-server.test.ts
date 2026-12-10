import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserCommand } from "../src/commands/ui.js";
import { runUsage } from "../src/commands/usage.js";
import { hasFullTextSearch } from "../src/core/search.js";
import {
	allowedHost,
	startUiServer,
	TOKEN_HEADER,
	type UiServer,
} from "../src/ui/server.js";
import { FIXTURE_CLAUDE_DIR } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cctab-ui-"));
let server: UiServer;
let assets: string;

beforeAll(async () => {
	process.env.CCTAB_CACHE_DIR = tmp();
	process.env.CCTAB_CONFIG_DIR = tmp();
	assets = tmp();
	fs.writeFileSync(path.join(assets, "app.js"), "console.log('app')");
	server = await startUiServer({
		claudeDir: FIXTURE_CLAUDE_DIR,
		assetsDir: assets,
		token: "t".repeat(48),
	});
});
afterAll(() => server.close());

/** Raw request, so tests can send any Host header and method. */
function request(
	pathname: string,
	{
		method = "GET",
		host = `127.0.0.1:${server.port}`,
		token = server.token as string | null,
	} = {},
): Promise<{
	status: number;
	headers: http.IncomingHttpHeaders;
	body: string;
}> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port: server.port,
				path: pathname,
				method,
				headers: { host, ...(token ? { [TOKEN_HEADER]: token } : {}) },
			},
			(res) => {
				let body = "";
				res.on("data", (d) => {
					body += d;
				});
				res.on("end", () =>
					resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
				);
			},
		);
		req.on("error", reject);
		req.end();
	});
}
const api = async (p: string) => {
	const r = await request(p);
	expect(r.status, r.body).toBe(200);
	return JSON.parse(r.body);
};

describe("cctab ui server: security", () => {
	it("listens only on 127.0.0.1 and gives a URL with the token", () => {
		expect(server.url).toBe(
			`http://127.0.0.1:${server.port}/?t=${server.token}`,
		);
	});

	it("refuses API calls without the right token", async () => {
		expect((await request("/api/usage", { token: null })).status).toBe(401);
		expect(
			(await request("/api/usage", { token: "x".repeat(48) })).status,
		).toBe(401);
		expect((await request("/api/usage", { token: "short" })).status).toBe(401);
	});

	it("refuses other Host headers (DNS rebinding)", async () => {
		expect(
			(await request("/api/usage", { host: "evil.example:80" })).status,
		).toBe(403);
		expect(
			(await request("/", { host: `evil.example:${server.port}` })).status,
		).toBe(403);
	});

	it("is read-only", async () => {
		for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
			const r = await request("/api/usage", { method });
			expect(r.status).toBe(405);
			expect(r.headers["access-control-allow-origin"]).toBeUndefined();
		}
	});

	it("serves the page with a strict CSP and no data in it", async () => {
		const r = await request("/", { token: null });
		expect(r.status).toBe(200);
		expect(r.headers["content-security-policy"]).toContain("script-src 'self'");
		expect(r.headers["content-security-policy"]).not.toContain("unsafe-inline");
		expect(r.headers["x-content-type-options"]).toBe("nosniff");
		expect(r.body).toContain('<script src="/app.js"');
		expect(r.body).not.toMatch(/<script>/);
		expect((await request("/app.js", { token: null })).body).toContain("app");
		expect((await request("/app.css", { token: null })).status).toBe(404);
		expect((await request("/../package.json")).status).toBe(404);
	});
});

describe("cctab ui server: API is the CLI's JSON", () => {
	it("usage", async () => {
		const periods = await api("/api/usage");
		expect(periods.periods.map((p: { period: string }) => p.period)).toContain(
			"All time",
		);
		const byModel = await api("/api/usage?by=model");
		expect(byModel.groupBy).toBe("model");
	});

	it.skipIf(!hasFullTextSearch())(
		"sessions, one session, its conversation, and search",
		async () => {
			const list = await api("/api/sessions");
			expect(list.sessions ?? list).toBeTruthy();
			const show = await api("/api/session?ref=alpha");
			expect(show.id ?? show.session?.id).toMatch(/^11111111/);
			const conv = await api("/api/conversation?ref=alpha");
			expect(JSON.stringify(conv)).toContain("flaky login test");
			const hits = await api("/api/search?q=login");
			expect(JSON.stringify(hits)).toContain("11111111");
			// The page gets unambiguous match markers, not the CLI's "**".
			const text = hits.sessions[0].snippets[0].text as string;
			expect(text.toLowerCase()).toContain("\u0001login\u0002");
			expect(text).not.toContain("**");
		},
	);

	it("doctor", async () => {
		const d = await api("/api/doctor");
		expect(d.baselineTokens).toBeGreaterThan(0);
	});

	it("reports bad input as 400 with the CLI's message, and unknown routes as 404", async () => {
		const r = await request("/api/session?ref=nothing-matches-this");
		expect(r.status).toBe(400);
		expect(JSON.parse(r.body).error).toMatch(/session/i);
		expect((await request("/api/session")).status).toBe(400);
		expect((await request("/api/nope")).status).toBe(404);
	});

	it("never writes an export file", async () => {
		const before = fs.readdirSync(process.cwd());
		await api("/api/conversation?ref=alpha");
		expect(fs.readdirSync(process.cwd())).toEqual(before);
	});
});

describe("review fixes", () => {
	it("accepts the bare host on port 80, where browsers drop :80", () => {
		expect(allowedHost("127.0.0.1", 80)).toBe(true);
		expect(allowedHost("localhost:80", 80)).toBe(true);
		expect(allowedHost("127.0.0.1", 4848)).toBe(false);
		expect(allowedHost("evil.example", 80)).toBe(false);
		expect(allowedHost(undefined, 80)).toBe(false);
	});

	it("filters the dashboard by the exact project, while the CLI keeps substring matching", async () => {
		const exact = await api("/api/usage?by=project&project=/home/dev/alpha");
		expect(exact.rows.map((r: { key: string }) => r.key)).toEqual([
			"/home/dev/alpha",
		]);
		// A prefix of a project's path must not pull that project in.
		const prefix = await api("/api/usage?by=project&project=/home/dev/alph");
		expect(prefix.rows).toEqual([]);
		const cli = JSON.parse(
			await runUsage({
				claudeDir: FIXTURE_CLAUDE_DIR,
				json: true,
				by: "project",
				project: "alph",
			}),
		);
		expect(cli.rows.map((r: { key: string }) => r.key)).toEqual([
			"/home/dev/alpha",
		]);
	});
});

describe("browserCommand", () => {
	it("passes the URL as one argument, never through a shell", () => {
		const url = "http://127.0.0.1:1/?t=a&b";
		expect(browserCommand(url, "win32")).toEqual([
			"rundll32",
			["url.dll,FileProtocolHandler", url],
		]);
		expect(browserCommand(url, "darwin")).toEqual(["open", [url]]);
		expect(browserCommand(url, "linux")).toEqual(["xdg-open", [url]]);
	});
});
