import { isJsonObject } from "../lib/json.ts";
import type { TrackerClient } from "../tracker/client.ts";
import type { AttachmentLink } from "./types.ts";
import { isJsonResponse } from "./filenames.ts";

export async function downloadAttachmentFile(
	tracker: TrackerClient,
	attachment: AttachmentLink,
): Promise<{ response: Response; filename?: string }> {
	const candidates = [
		`/attachments/${attachment.id}`,
		`/attachments/${attachment.id}/download`,
		attachment.url.replace(/^\/ajax\/v2/, ""),
	];
	let lastError: unknown;

	for (const path of candidates) {
		try {
			const response = await tracker.getRaw(path, {}, { Accept: "*/*" });

			if (isJsonResponse(response)) {
				const metadata = await response.clone().json();

				if (isJsonObject(metadata) && typeof metadata.content === "string") {
					return {
						response: await tracker.getRaw(
							metadata.content,
							{},
							{ Accept: "*/*" },
						),
						filename:
							typeof metadata.name === "string" ? metadata.name : undefined,
					};
				}
			}

			return { response };
		} catch (error) {
			lastError = error;
		}
	}

	throw (
		lastError ??
		new Error(`Failed to download attachment ${attachment.id}`)
	);
}
