import { z } from "zod";

// Loose schemas: we only name the fields we use. Extra fields are always allowed,
// and every optional field degrades gracefully. See docs/log-format.md §3.

const count = z.number().nonnegative().catch(0).default(0);

export const UsageSchema = z.looseObject({
	input_tokens: count,
	output_tokens: count,
	cache_creation_input_tokens: count,
	cache_read_input_tokens: count,
	cache_creation: z
		.looseObject({
			ephemeral_5m_input_tokens: count,
			ephemeral_1h_input_tokens: count,
		})
		.nullish()
		.catch(undefined),
	server_tool_use: z
		.looseObject({ web_search_requests: count })
		.nullish()
		.catch(undefined),
	speed: z.string().nullish().catch(undefined),
});

export const AssistantRecordSchema = z.looseObject({
	type: z.literal("assistant"),
	uuid: z.string().optional(),
	timestamp: z.string(),
	sessionId: z.string().optional(),
	session_id: z.string().optional(),
	cwd: z.string().nullish(),
	gitBranch: z.string().nullish(),
	isSidechain: z.boolean().optional(),
	requestId: z.string().nullish(),
	message: z.looseObject({
		id: z.string().optional(),
		model: z.string(),
		usage: UsageSchema,
	}),
});

export type AssistantRecord = z.infer<typeof AssistantRecordSchema>;

const ModelUsageSchema = z.looseObject({
	costUSD: z.number().catch(0).default(0),
	inputTokens: count,
	outputTokens: count,
	cacheReadInputTokens: count,
	cacheCreationInputTokens: count,
	cacheCreationEphemeral5mInputTokens: count,
	cacheCreationEphemeral1hInputTokens: count,
	webSearchRequests: count,
});

export const CostStateSchema = z.looseObject({
	type: z.literal("cost-state"),
	sessionId: z.string(),
	totalCostUSD: z.number(),
	/** Process start: the totals restart at 0 for every new Claude Code process (e.g. after /resume). */
	startTime: z.number().catch(0).default(0),
	modelUsage: z.record(z.string(), ModelUsageSchema).catch({}).default({}),
});

export const AiTitleSchema = z.looseObject({
	type: z.literal("ai-title"),
	sessionId: z.string(),
	aiTitle: z.string(),
});
