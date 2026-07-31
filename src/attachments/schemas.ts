import { z } from "zod";

/** Official v3 attachment metadata, retaining fields added by Tracker. */
export const attachmentSchema = z
	.object({
		id: z.union([z.string(), z.number()]),
		name: z.string(),
	})
	.catchall(z.unknown());

export const attachmentsResponseSchema = z.array(attachmentSchema);
export const attachmentIdResponseSchema = z.union([
	z.string(),
	z.number(),
	z.object({ id: z.union([z.string(), z.number()]) }).catchall(z.unknown()),
]);
export const attachmentUploadResponseSchema = z.union([
	attachmentSchema,
	attachmentIdResponseSchema,
]);
export type Attachment = z.infer<typeof attachmentSchema>;
export type AttachmentUploadResponse = z.infer<
	typeof attachmentUploadResponseSchema
>;
