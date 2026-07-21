import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrackerConfig } from "../config.ts";
import { TrackerClient } from "../tracker/client.ts";
import { downloadAttachmentFile } from "./download-file.ts";
import { extractAttachments } from "./extract.ts";
import {
	ensureExtension,
	readContentDispositionFilename,
	sanitizeFilename,
} from "./filenames.ts";
import type {
	DownloadIssueAttachmentsOptions,
	DownloadIssueAttachmentsResult,
	DownloadedAttachment,
} from "./types.ts";

export async function downloadIssueAttachments(
	issueKey: string,
	options: DownloadIssueAttachmentsOptions = {},
): Promise<DownloadIssueAttachmentsResult | null> {
	const tracker = new TrackerClient(options.config ?? getTrackerConfig());
	const issue = await tracker.getIssueWithComments(issueKey);
	const attachments = extractAttachments(issue);

	if (attachments.length === 0) {
		return null;
	}

	const outputDir =
		options.dir ?? (await mkdtemp(join(tmpdir(), "tracker-attachments-")));
	await Bun.write(join(outputDir, ".keep"), "");

	const files: DownloadedAttachment[] = [];

	for (const attachment of attachments) {
		const { response, filename: downloadedFilename } =
			await downloadAttachmentFile(tracker, attachment);
		const filename = sanitizeFilename(
			readContentDispositionFilename(response.headers) ??
				downloadedFilename ??
				attachment.name ??
				`attachment-${attachment.id}`,
		);
		const path = join(outputDir, ensureExtension(filename, response.headers));
		await Bun.write(path, await response.arrayBuffer());
		files.push({ id: attachment.id, path });
	}

	return { directory: outputDir, files };
}

export type {
	DownloadIssueAttachmentsOptions,
	DownloadIssueAttachmentsResult,
	DownloadedAttachment,
} from "./types.ts";
