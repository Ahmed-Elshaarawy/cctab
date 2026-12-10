import { spawn } from "node:child_process";
import type { Command } from "commander";
import { startUiServer } from "../ui/server.js";
import { c as pc } from "../utils/colors.js";
import { setIndexFreshness, UserError } from "./shared.js";

interface UiOptions {
	port?: string;
	open?: boolean;
	claudeDir?: string;
}

export function registerUi(program: Command): void {
	program
		.command("ui")
		.description("Local web dashboard: costs, sessions, and doctor")
		.option("--port <n>", "port on 127.0.0.1 (default: any free port)")
		.option("--no-open", "don't open the browser")
		.option("--claude-dir <path>", "Claude Code data folder")
		.addHelpText(
			"after",
			`
Examples:
  $ cctab ui
  $ cctab ui --port 4848 --no-open

The dashboard runs only on this computer (127.0.0.1) and only shows data: its buttons
copy cctab commands for you to run. The link holds a random key that changes every run.
Stop it with Ctrl+C.`,
		)
		.action(async (opts: UiOptions) => {
			const port = opts.port ? Number.parseInt(opts.port, 10) : 0;
			if (!Number.isInteger(port) || port < 0 || port > 65535)
				throw new UserError("--port must be a number from 1 to 65535.");
			// A page load asks several questions at once: scan the logs at most every 10 s.
			setIndexFreshness(10_000);
			let server: Awaited<ReturnType<typeof startUiServer>>;
			try {
				server = await startUiServer({ claudeDir: opts.claudeDir, port });
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === "EADDRINUSE")
					throw new UserError(
						`Port ${port} is in use. Try another --port, or leave it out.`,
					);
				throw err;
			}
			process.stdout.write(
				`${pc.green("✓")} cctab dashboard: ${pc.bold(server.url)}\n${pc.dim("  Only on this computer · read-only · Ctrl+C to stop")}\n`,
			);
			if (opts.open !== false) openBrowser(server.url);
			const stop = () => {
				void server.close().then(() => process.exit(0));
			};
			process.once("SIGINT", stop);
			process.once("SIGTERM", stop);
		});
}

/** The command that opens a URL in the default browser. No shell: the URL is one argument. */
export function browserCommand(
	url: string,
	platform: NodeJS.Platform = process.platform,
): [string, string[]] {
	if (platform === "win32")
		return ["rundll32", ["url.dll,FileProtocolHandler", url]];
	if (platform === "darwin") return ["open", [url]];
	return ["xdg-open", [url]];
}

function openBrowser(url: string): void {
	const [cmd, args] = browserCommand(url);
	try {
		const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
		child.on("error", () => {});
		child.unref();
	} catch {
		// No browser to open: the URL is printed above.
	}
}
