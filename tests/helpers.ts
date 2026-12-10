import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_CLAUDE_DIR = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"claude",
);

export const SID_A = "11111111-1111-4111-8111-111111111111";
export const SID_B = "22222222-2222-4222-8222-222222222222";

/** Hand-computed expected costs (USD) for each fixture response. See tests/fixtures/generate.mjs. */
export const EXPECTED = {
	// opus 5.5: 10×$4 + 1000×$20 + 20000×$0.20 read + 10000×$8 1h-write
	msg_A1: 0.10404,
	// opus 5.5, no 5m/1h breakdown → 5m: 5×$4 + 500×$20 + 30000×$0.20 + 2000×$5
	msg_A2: 0.02602,
	// haiku 5.5 ≤100K: 1000×$0.10 + 200×$0.50, plus 2 web searches × $0.01
	msg_S1: 0.0202,
	// haiku 5.5 >100K tier: 150000×$0.50 + 100×$2.50
	msg_S2: 0.07525,
	// sonnet 5.5: 100×$2 + 2000×$10 + 50000×$0.10 + 5000×$4
	msg_B1: 0.0452,
	// unknown model → no price
	msg_B2: null,
	// opus 5.5 fast (2×): (10×$4 + 1000×$20) × 2
	msg_B3: 0.04008,
} as const;

/** Session A's cost-state reports $0.01 more Haiku than its transcripts: background calls. */
export const BACKGROUND_A = 0.01;
