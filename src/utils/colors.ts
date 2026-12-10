import pc from "picocolors";

/**
 * Color only when it will render: off for NO_COLOR / --no-color, on for FORCE_COLOR,
 * otherwise only when the stream is a TTY. (picocolors alone enables color for every
 * Windows process, including piped output.)
 */
export function colorEnabled(
	stream: NodeJS.WriteStream = process.stdout,
	env = process.env,
): boolean {
	if (env.NO_COLOR || process.argv.includes("--no-color")) return false;
	if (env.FORCE_COLOR && env.FORCE_COLOR !== "0") return true;
	return Boolean(stream.isTTY) && env.TERM !== "dumb";
}

export type Colors = ReturnType<typeof pc.createColors>;

export const c: Colors = pc.createColors(colorEnabled(process.stdout));
export const cErr: Colors = pc.createColors(colorEnabled(process.stderr));
