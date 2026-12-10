// Streaming line reader with byte offsets, shared by the indexers and the transcript reader.
import fs from "node:fs";

export interface LineChunk {
	line: string;
	/** Byte offset just past this line's newline: resume from here next time. */
	end: number;
}

/**
 * Streams complete lines from `start` (a byte offset). A trailing partial line (a file
 * still being written) is NOT yielded, so the caller's saved offset never splits a record.
 * Memory use is bounded by the chunk size plus the longest line.
 */
export async function* readLines(
	filePath: string,
	start = 0,
): AsyncGenerator<LineChunk> {
	const stream = fs.createReadStream(filePath, {
		start,
		highWaterMark: 1 << 20,
	});
	let carry: Buffer | null = null;
	let offset = start; // byte offset of carry[0] / chunk[0]
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		const buf: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
		let lineStart = 0;
		let nl = buf.indexOf(10, lineStart);
		while (nl !== -1) {
			let lineEnd = nl;
			if (lineEnd > lineStart && buf[lineEnd - 1] === 13) lineEnd--; // CRLF
			yield {
				line: buf.toString("utf8", lineStart, lineEnd),
				end: offset + nl + 1,
			};
			lineStart = nl + 1;
			nl = buf.indexOf(10, lineStart);
		}
		carry = lineStart < buf.length ? buf.subarray(lineStart) : null;
		offset += lineStart;
	}
}
