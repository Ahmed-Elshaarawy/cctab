import { z } from "zod";

// Validates pricing.json. Used by tests and CI so a bad contributor edit fails fast.

const Rates = z.object({
	input: z.number().nonnegative(),
	output: z.number().nonnegative(),
	cacheWrite5m: z.number().nonnegative(),
	cacheWrite1h: z.number().nonnegative(),
	cacheRead: z.number().nonnegative(),
});

export const PricingSchema = z.strictObject({
	updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	source: z.string().optional(),
	notes: z.string().optional(),
	webSearchPerRequest: z.number().nonnegative(),
	models: z.record(
		z
			.string()
			.regex(
				/^[a-z0-9-.]+$/,
				"model ids are lowercase, undated (e.g. claude-opus-5-5)",
			),
		z.strictObject({
			...Rates.shape,
			fastMultiplier: z.number().positive().optional(),
			tiers: z
				.array(
					z.strictObject({
						...Rates.shape,
						aboveInputTokens: z.number().int().positive(),
					}),
				)
				.optional(),
		}),
	),
});
