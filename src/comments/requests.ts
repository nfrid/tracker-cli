import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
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
	assertPlainInput(input, "List comments options");
	const query: BuiltListCommentsRequest["query"] = {
		perPage: normalizePerPage(input.perPage),
	};
	if (input.expand !== undefined) query.expand = normalizeExpand(input.expand);
	if (input.id !== undefined) {
		query.id = normalizeOpaqueIdentifier(input.id);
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
	assertPlainInput(options, "Add comment request options");
	if (
		Object.hasOwn(input, "notifyFollowers") &&
		Object.hasOwn(options, "notifyFollowers")
	) {
		throw invalidArgument("notifyFollowers may be supplied only once.");
	}
	// The official v3 contract places isAddToFollowers in the query parameter
	// section, before the request body; it is not part of JSON body input.
	const notifyFollowers = Object.hasOwn(options, "notifyFollowers")
		? options.notifyFollowers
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
	assertPlainInput(input, "Comment input");
	const value = input as Record<string, unknown>;
	const body: JsonObject = {
		text: normalizeCommentText(value.text),
	};

	if (Object.hasOwn(value, "attachmentIds")) {
		const attachmentIds = value.attachmentIds;
		if (!Array.isArray(attachmentIds)) {
			throw invalidArgument("attachmentIds must be an array.");
		}
		const normalized: string[] = [];
		for (const attachmentId of attachmentIds) {
			const id = normalizeAttachmentIdentifier(attachmentId);
			if (normalized.includes(id)) {
				throw invalidArgument("Attachment IDs must be unique.");
			}
			normalized.push(id);
		}
		body.attachmentIds = normalized;
	}

	if (Object.hasOwn(value, "markupType")) {
		if (
			typeof value.markupType !== "string" ||
			value.markupType.trim() === ""
		) {
			throw invalidArgument("markupType must be a non-empty string.");
		}
		if (hasControlCharacters(value.markupType)) {
			throw invalidArgument("markupType must not contain control characters.");
		}
		body.markupType = value.markupType;
	}

	if (Object.hasOwn(value, "notifyFollowers")) {
		if (!allowNotifyFollowers) {
			throw invalidArgument(
				"notifyFollowers is only supported when adding a comment.",
			);
		}
		if (typeof value.notifyFollowers !== "boolean") {
			throw invalidArgument("notifyFollowers must be a boolean.");
		}
		return { body, notifyFollowers: value.notifyFollowers };
	}

	return { body };
}

function normalizeIssueIdentifier(value: unknown): string {
	return normalizeOpaqueIdentifier(value);
}

function normalizeCommentIdentifier(value: unknown): string {
	return normalizeOpaqueIdentifier(value);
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

function assertPlainInput(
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
