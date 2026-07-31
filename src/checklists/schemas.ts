import { z } from "zod";
import type { JsonObject } from "../tracker/schemas.ts";

/** Checklist fields required by Tracker; catchall preserves forward-compatible fields. */
export const checklistItemSchema = z
	.object({
		id: z.string(),
		text: z.string(),
		checked: z.boolean(),
	})
	.catchall(z.json());
export const checklistItemsResponseSchema = z.array(checklistItemSchema);

/** Mutation endpoints return an issue object, not the changed checklist item. */
export const checklistMutationResponseSchema = z
	.object({})
	.catchall(z.json())
	.superRefine((value, context) => {
		const id = value.id;
		const key = value.key;
		if (
			!(
				typeof id === "string" ||
				(typeof id === "number" && Number.isFinite(id))
			) &&
			!(typeof key === "string")
		) {
			context.addIssue({
				code: "custom",
				message: "Checklist mutation response must contain id or key.",
				path: [],
			});
		}
	});

export type ChecklistItem = z.infer<typeof checklistItemSchema>;
export type ChecklistMutationResponse = JsonObject;
