import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "../tracker/identifiers.ts";
import type {
	AddIssueLinkInput,
	BuiltAddIssueLinkRequest,
	BuiltDeleteIssueLinkRequest,
	BuiltListIssueLinksRequest,
	IssueLinkRelationship,
} from "./types.ts";
import { ISSUE_LINK_RELATIONSHIPS, MAX_ISSUE_LINKS_LIMIT } from "./types.ts";

/** Build the exact v3 issue-link collection GET request. */
export function buildListIssueLinksRequest(
	issue: string,
): BuiltListIssueLinksRequest {
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssue(issue))}/links`,
	};
}

/** Build the exact v3 issue-link creation request. */
export function buildAddIssueLinkRequest(
	issue: string,
	input: AddIssueLinkInput,
): BuiltAddIssueLinkRequest {
	const normalizedIssue = normalizeIssue(issue);
	const parsed = normalizeAddInput(input);
	return {
		method: "POST",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/links`,
		body: { relationship: parsed.relationship, issue: parsed.issue },
	};
}

/** Build the exact v3 issue-link deletion request. */
export function buildDeleteIssueLinkRequest(
	issue: string,
	linkId: string,
): BuiltDeleteIssueLinkRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssue(issue))}/links/${encodeOpaqueIdentifier(normalizeLinkId(linkId))}`,
	};
}

/** Compatibility aliases for callers that use the shorter resource spelling. */
export const buildListLinksRequest = buildListIssueLinksRequest;
export const buildListIssueLinkRequest = buildListIssueLinksRequest;
export const buildListRequest = buildListIssueLinksRequest;
export const buildAddLinkRequest = buildAddIssueLinkRequest;
export const buildDeleteLinkRequest = buildDeleteIssueLinkRequest;

export function normalizeIssueLinkLimit(value: unknown): number {
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > MAX_ISSUE_LINKS_LIMIT
	) {
		throw invalidArgument(
			"Issue link limit must be an integer from 1 to 1000.",
		);
	}
	return value as number;
}

export function normalizeIssueLinkRelationship(
	value: unknown,
): IssueLinkRelationship {
	if (
		typeof value !== "string" ||
		!(ISSUE_LINK_RELATIONSHIPS as readonly string[]).includes(value)
	) {
		throw invalidArgument("Issue link relationship is invalid.");
	}
	return value as IssueLinkRelationship;
}

export function normalizeIssueLinkIdentifier(value: unknown): string {
	return normalizeOpaque(value, "Issue link identifier");
}

function normalizeIssue(value: unknown): string {
	return normalizeOpaque(value, "Issue link issue identifier");
}

function normalizeLinkId(value: unknown): string {
	return normalizeOpaque(value, "Issue link ID");
}

function normalizeOpaque(value: unknown, label: string): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError) {
			throw invalidArgument(`${label} is invalid.`);
		}
		throw error;
	}
}

function normalizeAddInput(input: unknown): AddIssueLinkInput {
	assertPlainDataRecord(input, "Add issue link input");
	rejectUnknownKeys(input, ["relationship", "issue"], "Add issue link input");
	const relationship = readDataProperty(input, "relationship");
	const linkedIssue = readDataProperty(input, "issue");
	if (!relationship.present || relationship.value === undefined) {
		throw invalidArgument("Issue link relationship is required.");
	}
	if (!linkedIssue.present || linkedIssue.value === undefined) {
		throw invalidArgument("Linked issue is required.");
	}
	return {
		relationship: normalizeIssueLinkRelationship(relationship.value),
		issue: normalizeOpaque(linkedIssue.value, "Linked issue identifier"),
	};
}

export function assertPlainDataRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw invalidArgument(`${label} must be a plain object.`);
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw invalidArgument(`${label} must be a plain object.`);
	}
	assertOwnDataDescriptors(value, label);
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

function assertOwnDataDescriptors(value: object, label: string): void {
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidArgument(
				`${label} property ${safeKeyName(key)} must be a data property.`,
			);
		}
	}
}

function safeKeyName(key: string | symbol): string {
	const raw = typeof key === "symbol" ? key.toString() : key;
	return [...raw]
		.map((character) => {
			const code = character.codePointAt(0) ?? 0;
			return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
				? `\\u${code.toString(16).padStart(4, "0")}`
				: character;
		})
		.join("");
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
