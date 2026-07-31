import { z } from "zod";
import { jsonSchema } from "../tracker/schemas.ts";

/** Required useful fields from the v3 worklog response; unknown fields pass through. */
export const worklogSchema = z
	.object({
		id: z.union([z.string(), z.number()]),
		start: z.string(),
		duration: z.string(),
	})
	.catchall(jsonSchema);

export const worklogsResponseSchema = z.array(worklogSchema);

export type Worklog = z.infer<typeof worklogSchema>;
