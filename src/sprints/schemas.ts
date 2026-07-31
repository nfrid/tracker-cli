import { z } from "zod";
import { issueMutationResponseSchema, jsonSchema } from "../tracker/schemas.ts";

/** Tracker returns sprint IDs as either numbers or strings. */
export const sprintIdentifierSchema = z.union([
	z.string().min(1),
	z.number().finite(),
]);

/** Required v3 sprint data; unknown JSON fields are deliberately retained. */
export const sprintSchema = z
	.object({
		id: sprintIdentifierSchema,
		version: z.number().finite().optional(),
		name: z.string().optional(),
		board: jsonSchema.optional(),
		status: jsonSchema.optional(),
		archived: z.boolean().optional(),
		dates: jsonSchema.optional(),
	})
	.catchall(jsonSchema);

export const sprintsResponseSchema = z.array(sprintSchema);
export const sprintResponseSchema = sprintSchema;
export const issueSprintsResponseSchema = issueMutationResponseSchema;

export type Sprint = z.infer<typeof sprintSchema>;
export type SprintsResponse = z.infer<typeof sprintsResponseSchema>;
export type IssueSprintsResponse = z.infer<typeof issueSprintsResponseSchema>;
