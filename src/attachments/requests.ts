import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
} from "../tracker/identifiers.ts";
import { normalizeAttachmentFilename } from "./filenames.ts";
import type {
	BuiltAttachmentRequest,
	BuiltAttachmentUploadPlan,
	BuiltUploadAttachmentRequest,
} from "./types.ts";

export type UploadAttachmentRequestInput = {
	filename?: string;
};

/** Build the documented issue-scoped attachment collection request. */
export function buildListAttachmentsRequest(
	issue: string,
): BuiltAttachmentRequest {
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(issue)}/attachments`,
	};
}

/** Build the documented issue-scoped multipart upload request. */
export function buildUploadAttachmentRequest(
	issue: string,
	input: UploadAttachmentRequestInput = {},
): BuiltUploadAttachmentRequest {
	const filename = readFilename(input);
	return {
		method: "POST",
		path: `/issues/${encodeOpaqueIdentifier(issue)}/attachments/`,
		...(filename === undefined ? {} : { query: { filename } }),
	};
}

/** Build the documented temporary multipart upload request. */
export function buildUploadTemporaryAttachmentRequest(
	input: UploadAttachmentRequestInput = {},
): BuiltUploadAttachmentRequest {
	const filename = readFilename(input);
	return {
		method: "POST",
		path: "/attachments/",
		...(filename === undefined ? {} : { query: { filename } }),
	};
}

export function buildDownloadAttachmentRequest(
	issue: string,
	fileId: string,
	filename: string,
): BuiltAttachmentRequest {
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(issue)}/attachments/${encodeOpaqueIdentifier(fileId)}/${encodeOpaqueIdentifier(filename)}`,
	};
}

export function buildDeleteAttachmentRequest(
	issue: string,
	fileId: string,
): BuiltAttachmentRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(issue)}/attachments/${encodeOpaqueIdentifier(fileId)}`,
	};
}

export function buildUploadAttachmentPlan(
	issue: string,
	input: { filename: string; size: number; type?: string },
): BuiltAttachmentUploadPlan {
	return buildUploadPlan(
		buildUploadAttachmentRequest(issue, { filename: input.filename }),
		input,
	);
}

export function buildUploadTemporaryAttachmentPlan(input: {
	filename: string;
	size: number;
	type?: string;
}): BuiltAttachmentUploadPlan {
	return buildUploadPlan(
		buildUploadTemporaryAttachmentRequest({ filename: input.filename }),
		input,
	);
}

function buildUploadPlan(
	request: BuiltUploadAttachmentRequest,
	input: { filename: string; size: number; type?: string },
): BuiltAttachmentUploadPlan {
	if (!Number.isSafeInteger(input.size) || input.size < 0) {
		throw invalidArgument(
			"Attachment file size must be a non-negative integer.",
		);
	}
	if (input.type !== undefined && typeof input.type !== "string") {
		throw invalidArgument("Attachment file type must be a string.");
	}
	return {
		...request,
		multipart: {
			field: "file",
			name: normalizeAttachmentFilename(input.filename),
			size: input.size,
			...(input.type ? { type: input.type } : {}),
		},
	};
}

function readFilename(input: UploadAttachmentRequestInput): string | undefined {
	assertPlainDataRecord(input, "Attachment upload request input");
	rejectUnknownKeys(input, ["filename"], "Attachment upload request input");
	const value = Object.getOwnPropertyDescriptor(input, "filename");
	if (value === undefined || value.value === undefined) return undefined;
	return normalizeAttachmentFilename(value.value);
}

export function assertPlainDataRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	if (
		value === null ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Object.prototype
	) {
		throw invalidArgument(`${label} must be a plain object.`);
	}
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidArgument(`${label} properties must be data properties.`);
		}
	}
}

export function rejectUnknownKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	label: string,
): void {
	const accepted = new Set(allowed);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || !accepted.has(key)) {
			throw invalidArgument(`Unknown ${label} key.`);
		}
	}
}

export function readDataProperty(
	value: Record<string, unknown>,
	key: string,
): { present: boolean; value?: unknown } {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (descriptor === undefined) return { present: false };
	if (descriptor.get !== undefined || descriptor.set !== undefined) {
		throw invalidArgument(`Property ${key} must be a data property.`);
	}
	return { present: true, value: descriptor.value };
}

export function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}

// Keep the identifier import's validation visible to callers through builders.
export function normalizeAttachmentIdentifier(value: unknown): string {
	return normalizeOpaqueIdentifier(value);
}
