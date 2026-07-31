import { z } from "zod";
import { jsonSchema } from "../tracker/schemas.ts";

/** Comment fields required by the v3 comments contract. Unknown API fields pass through. */
export const commentSchema = z
	.object({
		id: z.union([z.string(), z.number()]),
		text: z.string(),
	})
	.catchall(jsonSchema);

export const commentsResponseSchema = z.array(commentSchema);

export type Comment = z.infer<typeof commentSchema>;
