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
export const transitionsResponseSchema = z.array(jsonObjectSchema);
export const resolutionsResponseSchema = z.array(jsonObjectSchema);
export const issueCountResponseSchema = z.union([
	z.number(),
	z.object({ count: z.number() }).catchall(jsonSchema),
]);

export type IssueWithComments = z.infer<typeof issueWithCommentsSchema>;
export type TrackerIssue = z.infer<typeof issueMutationResponseSchema>;
export type TrackerTransition = z.infer<
	typeof transitionsResponseSchema
>[number];
export type TrackerResolution = z.infer<
	typeof resolutionsResponseSchema
>[number];
