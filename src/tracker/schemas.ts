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

export type IssueWithComments = z.infer<typeof issueWithCommentsSchema>;
