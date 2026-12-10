// Fast entry: dist/statusline.js. The installer points Claude Code straight at this file,
// skipping commander and zod. `cctab statusline` (via cli.ts) runs the same code.
import { main } from "./run.js";

await main();
