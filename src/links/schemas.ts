import { z } from "zod";
import { jsonSchema } from "../tracker/schemas.ts";

const usefulIdentifierSchema = z.union([
	z.string().min(1),
	z.number().finite(),
]);

const linkTypeSchema = z
	.object({ id: usefulIdentifierSchema })
	.catchall(jsonSchema);

const linkedObjectSchema = z
	.object({ id: usefulIdentifierSchema, key: z.string().min(1) })
	.catchall(jsonSchema);

/** Required v3 link fields; unknown API fields are intentionally preserved. */
export const issueLinkSchema = z
	.object({
		id: usefulIdentifierSchema,
		type: linkTypeSchema,
		direction: z.enum(["inward", "outward"]),
		object: linkedObjectSchema,
	})
	.catchall(jsonSchema);

export const issueLinksResponseSchema = z.array(issueLinkSchema);

export type IssueLink = z.infer<typeof issueLinkSchema>;
