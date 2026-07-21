import type { TrackerConfig } from "../config.ts";

export type DownloadIssueAttachmentsOptions = {
	dir?: string;
	config?: TrackerConfig;
};

export type DownloadedAttachment = {
	id: string;
	path: string;
};

export type DownloadIssueAttachmentsResult = {
	directory: string;
	files: DownloadedAttachment[];
};

export type AttachmentLink = {
	id: string;
	name?: string;
	url: string;
};
