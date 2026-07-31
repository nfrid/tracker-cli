import { z } from "zod";

export const jsonSchema: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonSchema),
		z.record(z.string(), jsonSchema),
	]),
);

export const jsonObjectSchema = z.record(z.string(), jsonSchema);
export const jsonArraySchema = z.array(jsonSchema);

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export const issueWithCommentsSchema = z
	.object({
		comments: jsonArraySchema,
	})
	.catchall(jsonSchema);

/** Endpoint response schemas live with the Tracker client, not CLI handlers. */
export const issueSearchResponseSchema = z.array(jsonObjectSchema);
export const issueMutationResponseSchema = jsonObjectSchema;

const trackerIdentifierSchema = z.union([z.string(), z.number()]);

export const transitionTargetSchema = z
	.object({
		id: trackerIdentifierSchema,
		key: z.string(),
		display: z.string().optional(),
	})
	.catchall(jsonSchema);

export const transitionScreenSchema = z.object({}).catchall(jsonSchema);

export const transitionSchema = z
	.object({
		id: z.string(),
		to: transitionTargetSchema,
		screen: transitionScreenSchema.optional(),
	})
	.catchall(jsonSchema);

export const resolutionSchema = z
	.object({
		id: trackerIdentifierSchema,
		key: z.string(),
		name: z.string(),
	})
	.catchall(jsonSchema);

export const transitionsResponseSchema = z.array(transitionSchema);
export const resolutionsResponseSchema = z.array(resolutionSchema);
export const executeTransitionResponseSchema = z.union([
	transitionsResponseSchema,
	issueMutationResponseSchema,
]);
export const issueCountResponseSchema = z.union([
	z.number(),
	z.object({ count: z.number() }).catchall(jsonSchema),
]);

export type IssueWithComments = z.infer<typeof issueWithCommentsSchema>;
export type TrackerIssue = z.infer<typeof issueMutationResponseSchema>;
export type TransitionTarget = z.infer<typeof transitionTargetSchema>;
export type TransitionScreen = z.infer<typeof transitionScreenSchema>;
export type TrackerTransition = z.infer<typeof transitionSchema>;
export type TrackerResolution = z.infer<typeof resolutionSchema>;
export type ExecuteTransitionResponse = z.infer<
	typeof executeTransitionResponseSchema
>;
