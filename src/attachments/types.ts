import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { Attachment, AttachmentUploadResponse } from "./schemas.ts";

export type AttachmentRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;

export type AttachmentsRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
	baseUrl?: string;
};
export type AttachmentsClient = AttachmentsRequestClient;

export type AttachmentsServiceOptions = AttachmentRequestControls & {
	config?: TrackerConfig;
	client?: AttachmentsRequestClient;
	request?: AttachmentRequestControls;
	controls?: AttachmentRequestControls;
	baseUrl?: string;
};

export type ListAttachmentsOptions = AttachmentsServiceOptions & {
	limit?: number;
};

export type AttachmentFile = Blob;
export type UploadAttachmentOptions = AttachmentsServiceOptions & {
	/** Optional documented query filename. */
	filename?: string;
	/** Safe multipart basename used when query filename is omitted. */
	multipartName?: string;
};
export type UploadTemporaryAttachmentOptions = UploadAttachmentOptions;
export type UploadTemporaryAttachmentResult = AttachmentUploadResponse;

export type DownloadAttachmentOptions = AttachmentsServiceOptions & {
	filename?: string;
	dir?: string;
};
export type DeleteAttachmentOptions = AttachmentsServiceOptions;

export type BuiltAttachmentRequest = {
	method: "GET" | "POST" | "DELETE";
	path: string;
	query?: Record<string, string>;
};
export type BuiltUploadAttachmentRequest = BuiltAttachmentRequest & {
	method: "POST";
	path: string;
	query?: { filename: string };
};
export type BuiltAttachmentUploadPlan = BuiltUploadAttachmentRequest & {
	multipart: {
		field: "file";
		name: string;
		size: number;
		type?: string;
	};
};

export type BuiltUploadAttachmentPlan = BuiltAttachmentUploadPlan;

export type AttachmentDownloadResult = {
	id: string;
	name: string;
	path: string;
};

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
export type AttachmentDownloadMetadata = AttachmentDownloadResult &
	Partial<Attachment>;
export type AttachmentResponse = Attachment;
export type AttachmentHeaders = TrackerHeaders;
