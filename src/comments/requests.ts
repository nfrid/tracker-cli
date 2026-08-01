import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "../tracker/identifiers.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type {
	AddCommentInput,
	AddCommentRequestOptions,
	BuiltAddCommentRequest,
	BuiltDeleteCommentRequest,
	BuiltEditCommentRequest,
	BuiltListCommentsRequest,
	CommentExpand,
	EditCommentInput,
} from "./types.ts";
import {
	COMMENT_EXPANDS,
	DEFAULT_COMMENTS_PAGE_SIZE as PAGE_SIZE,
} from "./types.ts";

export type ListCommentsRequestInput = {
	expand?: CommentExpand;
	perPage?: number;
	id?: string;
};

/** Build the exact v3 collection GET request without performing I/O. */
export function buildListCommentsRequest(
	issue: string,
	input: ListCommentsRequestInput = {},
): BuiltListCommentsRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	assertPlainDataRecord(input, "List comments options");
	rejectUnknownKeys(
		input,
		["expand", "perPage", "id"],
		"List comments options",
	);
	const expand = readDataProperty(input, "expand");
	const perPage = readDataProperty(input, "perPage");
	const id = readDataProperty(input, "id");
	const query: BuiltListCommentsRequest["query"] = {
		perPage: normalizePerPage(perPage.present ? perPage.value : undefined),
	};
	if (expand.present && expand.value !== undefined) {
		query.expand = normalizeExpand(expand.value);
	}
	if (id.present && id.value !== undefined) {
		query.id = normalizeCommentIdentifier(id.value);
	}
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/comments`,
		query,
	};
}

/** Build the exact v3 add-comment request without performing I/O. */
export function buildAddCommentRequest(
	issue: string,
	input: AddCommentInput,
	options: AddCommentRequestOptions = {},
): BuiltAddCommentRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	const parsed = normalizeCommentInput(input, true);
	assertPlainDataRecord(options, "Add comment request options");
	rejectUnknownKeys(
		options,
		["notifyFollowers"],
		"Add comment request options",
	);
	const inputNotify = readDataProperty(input, "notifyFollowers");
	const optionNotify = readDataProperty(options, "notifyFollowers");
	if (inputNotify.present && optionNotify.present) {
		throw invalidArgument("notifyFollowers may be supplied only once.");
	}
	// The official v3 contract places isAddToFollowers in the query parameter
	// section, before the request body; it is not part of JSON body input.
	const notifyFollowers = optionNotify.present
		? optionNotify.value
		: parsed.notifyFollowers;
	if (notifyFollowers !== undefined && typeof notifyFollowers !== "boolean") {
		throw invalidArgument("notifyFollowers must be a boolean.");
	}
	return {
		method: "POST",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/comments`,
		...(notifyFollowers === undefined
			? {}
			: { query: { isAddToFollowers: notifyFollowers } }),
		body: parsed.body,
	};
}

/** Build the exact v3 edit-comment request without performing I/O. */
export function buildEditCommentRequest(
	issue: string,
	commentId: string,
	input: EditCommentInput,
): BuiltEditCommentRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	const normalizedComment = normalizeCommentIdentifier(commentId);
	const parsed = normalizeCommentInput(input, false);
	return {
		method: "PATCH",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/comments/${encodeOpaqueIdentifier(normalizedComment)}`,
		body: parsed.body,
	};
}

/** Build the exact v3 delete-comment request without performing I/O. */
export function buildDeleteCommentRequest(
	issue: string,
	commentId: string,
): BuiltDeleteCommentRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssueIdentifier(issue))}/comments/${encodeOpaqueIdentifier(normalizeCommentIdentifier(commentId))}`,
	};
}

/** Normalize a comment text-file value without exposing its contents in errors. */
export function normalizeCommentText(value: unknown): string {
	if (typeof value !== "string") {
		throw invalidArgument("Comment text must be a string.");
	}
	if (value.length === 0) {
		throw invalidArgument("Comment text must not be empty.");
	}
	return value;
}

export function normalizeCommentExpand(value: unknown): CommentExpand {
	return normalizeExpand(value);
}

export function normalizeCommentLimit(value: unknown): number {
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > 1_000
	) {
		throw invalidArgument("Comment limit must be an integer from 1 to 1000.");
	}
	return value as number;
}

export function normalizeCommentPageSize(value: unknown): number {
	return normalizePerPage(value);
}

function normalizeCommentInput(
	input: unknown,
	allowNotifyFollowers: boolean,
): { body: JsonObject; notifyFollowers?: boolean } {
	assertPlainDataRecord(input, "Comment input");
	rejectUnknownKeys(
		input,
		allowNotifyFollowers
			? ["text", "attachmentIds", "markupType", "notifyFollowers"]
			: ["text", "attachmentIds", "markupType"],
		"Comment input",
	);
	const text = readDataProperty(input, "text");
	const attachmentIdsValue = readDataProperty(input, "attachmentIds");
	const markupType = readDataProperty(input, "markupType");
	const notifyFollowers = readDataProperty(input, "notifyFollowers");
	const body: JsonObject = {
		text: normalizeCommentText(text.present ? text.value : undefined),
	};

	if (attachmentIdsValue.present) {
		const attachmentIds = attachmentIdsValue.value;
		const values = readAttachmentIdValues(attachmentIds);
		const normalized: string[] = [];
		for (const attachmentId of values) {
			const id = normalizeAttachmentIdentifier(attachmentId);
			if (normalized.includes(id)) {
				throw invalidArgument("Attachment IDs must be unique.");
			}
			normalized.push(id);
		}
		body.attachmentIds = normalized;
	}

	if (markupType.present) {
		if (
			typeof markupType.value !== "string" ||
			markupType.value.trim() === ""
		) {
			throw invalidArgument("markupType must be a non-empty string.");
		}
		if (hasControlCharacters(markupType.value)) {
			throw invalidArgument("markupType must not contain control characters.");
		}
		body.markupType = markupType.value;
	}

	if (notifyFollowers.present) {
		if (!allowNotifyFollowers) {
			throw invalidArgument(
				"notifyFollowers is only supported when adding a comment.",
			);
		}
		if (typeof notifyFollowers.value !== "boolean") {
			throw invalidArgument("notifyFollowers must be a boolean.");
		}
		return { body, notifyFollowers: notifyFollowers.value };
	}

	return { body };
}

function normalizeIssueIdentifier(value: unknown): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError)
			throw invalidArgument("Comment issue identifier is invalid.");
		throw error;
	}
}

function normalizeCommentIdentifier(value: unknown): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError)
			throw invalidArgument("Comment identifier is invalid.");
		throw error;
	}
}

function normalizeAttachmentIdentifier(value: unknown): string {
	return normalizeOpaqueIdentifier(value);
}

function normalizeExpand(value: unknown): CommentExpand {
	if (
		typeof value !== "string" ||
		!(COMMENT_EXPANDS as readonly string[]).includes(value)
	) {
		throw invalidArgument("expand must be one of attachments, html, or all.");
	}
	return value as CommentExpand;
}

function normalizePerPage(value: unknown): number {
	if (value === undefined) return PAGE_SIZE;
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > 1_000
	) {
		throw invalidArgument("perPage must be an integer from 1 to 1000.");
	}
	return value as number;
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
		if (descriptor === undefined) continue;
		if (descriptor.get !== undefined || descriptor.set !== undefined) {
			throw invalidArgument(
				`${label} property ${safeKeyName(key)} must be a data property.`,
			);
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
			throw invalidArgument(`Unknown ${label} key: ${safeKeyName(key)}.`);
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
		throw invalidArgument(
			`Property ${safeKeyName(key)} must be a data property.`,
		);
	}
	return { present: true, value: descriptor.value };
}

function readAttachmentIdValues(value: unknown): unknown[] {
	if (
		!Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Array.prototype
	) {
		throw invalidArgument("attachmentIds must be a normal array.");
	}
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined) continue;
		if (descriptor.get !== undefined || descriptor.set !== undefined) {
			throw invalidArgument(
				"attachmentIds must not contain accessor properties.",
			);
		}
		if (key === Symbol.iterator) {
			throw invalidArgument("attachmentIds must not define a custom iterator.");
		}
	}
	const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
	if (!Number.isSafeInteger(length) || length < 0) {
		throw invalidArgument("attachmentIds must be a dense array.");
	}
	const result: unknown[] = [];
	for (let index = 0; index < length; index += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value")) {
			throw invalidArgument("attachmentIds must be a dense array.");
		}
		result.push(descriptor.value);
	}
	return result;
}

function safeKeyName(key: string | symbol): string {
	const raw = typeof key === "symbol" ? key.toString() : key;
	let result = "";
	for (const character of raw) {
		const code = character.codePointAt(0) ?? 0;
		result +=
			code <= 0x1f || (code >= 0x7f && code <= 0x9f)
				? `\\u${code.toString(16).padStart(4, "0")}`
				: character;
	}
	return result;
}

function hasControlCharacters(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
	}
	return false;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
