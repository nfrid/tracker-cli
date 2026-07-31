import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrackerConfig } from "../config.ts";
import { TrackerClient } from "../tracker/client.ts";
import { downloadAttachmentFile } from "./download-file.ts";
import { extractAttachments } from "./extract.ts";
import {
	createAttachmentMarker,
	makeAttachmentDirectory,
	writeAttachmentResponse,
} from "./files.ts";
import type {
	DownloadedAttachment,
	DownloadIssueAttachmentsOptions,
	DownloadIssueAttachmentsResult,
} from "./types.ts";

export async function downloadIssueAttachments(
	issueKey: string,
	options: DownloadIssueAttachmentsOptions = {},
): Promise<DownloadIssueAttachmentsResult | null> {
	const tracker = new TrackerClient(options.config ?? getTrackerConfig());
	const issue = await tracker.getIssueWithComments(issueKey);
	const attachments = extractAttachments(issue);

	if (attachments.length === 0) return null;

	const outputDir = await makeAttachmentDirectory(
		options.dir ?? (await mkdtemp(join(tmpdir(), "tracker-attachments-"))),
	);
	await createAttachmentMarker(outputDir);

	const files: DownloadedAttachment[] = [];
	for (const attachment of attachments) {
		const { response, filename: downloadedFilename } =
			await downloadAttachmentFile(tracker, attachment);
		const written = await writeAttachmentResponse(
			response,
			outputDir,
			downloadedFilename ?? attachment.name ?? `attachment-${attachment.id}`,
		);
		files.push({ id: attachment.id, path: written.path });
	}

	return { directory: outputDir, files };
}

export type {
	DownloadedAttachment,
	DownloadIssueAttachmentsOptions,
	DownloadIssueAttachmentsResult,
} from "./types.ts";
