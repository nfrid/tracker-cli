import { isJsonObject } from "../lib/json.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { AttachmentLink } from "./types.ts";

const ATTACHMENT_MARKDOWN_PATTERN =
	/!\[(?<name>[^\]]*)\]\((?<url>\/ajax\/v2\/attachments\/(?<id>\d+)[^\s)]*)(?:\s+=\d+x\d+)?\)/g;

export function extractAttachments(issue: JsonObject): AttachmentLink[] {
	const texts = [
		issue.description,
		...(Array.isArray(issue.comments)
			? issue.comments.map((comment) =>
					isJsonObject(comment) ? comment.text : undefined,
				)
			: []),
	].filter((text): text is string => typeof text === "string");
	const seen = new Set<string>();
	const attachments: AttachmentLink[] = [];

	for (const text of texts) {
		for (const match of text.matchAll(ATTACHMENT_MARKDOWN_PATTERN)) {
			const { id, name, url } = match.groups ?? {};

			if (!id || !url || seen.has(id)) {
				continue;
			}

			seen.add(id);
			attachments.push({ id, name: name || undefined, url });
		}
	}

	return attachments;
}
