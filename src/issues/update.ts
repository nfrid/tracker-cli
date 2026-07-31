import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	TrackerClient,
	type TrackerRequestControls,
} from "../tracker/client.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";
import { type CreateInput, parseGenericFields } from "./create.ts";

export type UpdateUnsetField = "assignee" | "sprint";

export type UpdateInput = Omit<CreateInput, "summary"> & {
	summary?: string;
	/** Fields to clear explicitly. */
	unset?: readonly UpdateUnsetField[];
	/** Clear all tags. */
	clearTags?: boolean;
};

export type BuiltUpdateRequest = {
	method: "PATCH";
	path: `/issues/${string}`;
	body: JsonObject;
};

export type UpdateClient = Pick<TrackerClient, "updateIssue">;

export type UpdateOptions = TrackerRequestControls & {
	config?: TrackerConfig;
	client?: UpdateClient;
	/** Optional grouped request controls for callers that prefer this shape. */
	request?: TrackerRequestControls;
	controls?: TrackerRequestControls;
};

const TYPED_FIELDS = [
	"summary",
	"description",
	"queue",
	"type",
	"priority",
	"assignee",
	"parent",
	"sprint",
	"tags",
] as const;

type TypedField = (typeof TYPED_FIELDS)[number];

/**
 * Normalize and validate an issue key before it is encoded into a request
 * path. The returned value is safe to pass to TrackerClient.updateIssue,
 * which performs the one and only URI encoding step.
 */
export function normalizeUpdateIssueKey(issueKey: string): string {
	if (typeof issueKey !== "string") {
		throw invalidArgument("Issue key must be a string.");
	}

	const normalized = issueKey.trim();
	if (normalized.length === 0) {
		throw invalidArgument("Issue key must not be empty.");
	}
	if (hasControlCharacter(normalized)) {
		throw invalidArgument("Issue key must not contain control characters.");
	}
	if (hasUnpairedSurrogate(normalized)) {
		throw invalidArgument("Issue key must contain valid Unicode characters.");
	}
	return normalized;
}

/** Build the exact Tracker update request without performing I/O. */
export function buildUpdateRequest(
	issueKey: string,
	input: UpdateInput = {},
): BuiltUpdateRequest {
	try {
		return buildUpdateRequestUnsafe(issueKey, input);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidArgument("Update input is invalid.");
	}
}

/** Update an issue using the same pure request builder as dry runs. */
export async function updateIssue(
	issueKey: string,
	input: UpdateInput = {},
	options: UpdateOptions = {},
): Promise<JsonObject> {
	if (!isRecord(options)) {
		throw invalidArgument("Update options must be an object.");
	}
	validateUpdateOptions(options);

	const normalizedKey = normalizeUpdateIssueKey(issueKey);
	const built = buildUpdateRequest(normalizedKey, input);
	const client = options.client;

	if (client !== undefined) {
		return client.updateIssue(
			normalizedKey,
			built.body,
			mergeRequestControls(options),
		);
	}

	const config = options.config ?? getTrackerConfig();
	validateRuntimeTrackerConfig(config);
	return new TrackerClient(config).updateIssue(
		normalizedKey,
		built.body,
		mergeRequestControls(options),
	);
}

function buildUpdateRequestUnsafe(
	issueKey: string,
	input: UpdateInput,
): BuiltUpdateRequest {
	const normalizedKey = normalizeUpdateIssueKey(issueKey);
	if (!isRecord(input)) {
		throw invalidArgument("Update input must be an object.");
	}

	const body = parseInputFields(input);
	const typedFields = new Set<TypedField>();
	for (const field of TYPED_FIELDS) {
		if (hasDefinedOwnProperty(input, field)) typedFields.add(field);
	}

	const unset = parseUnset(input.unset);
	const clearTags = parseClearTags(input.clearTags);
	validateClearCollisions(body, typedFields, unset, clearTags);

	applyTypedField(body, input, "summary", validateSummary);
	applyTypedField(body, input, "description", validateDescription);
	for (const field of [
		"queue",
		"type",
		"priority",
		"assignee",
		"parent",
	] as const) {
		applyTypedField(body, input, field, (value) =>
			normalizeRequiredString(value, field),
		);
	}
	applyTypedField(body, input, "sprint", (value) => [
		normalizeRequiredString(value, "sprint"),
	]);
	applyTypedField(body, input, "tags", normalizeTags);

	for (const field of unset) defineJsonProperty(body, field, null);
	if (clearTags) defineJsonProperty(body, "tags", []);

	if (Object.keys(body).length === 0) {
		throw invalidArgument("At least one issue field must be updated.");
	}

	return {
		method: "PATCH",
		path: `/issues/${encodeURIComponent(normalizedKey)}`,
		body,
	};
}

function parseInputFields(input: Record<string, unknown>): JsonObject {
	const hasFields = hasDefinedOwnProperty(input, "fields");
	const hasGenericFields = hasDefinedOwnProperty(input, "genericFields");
	if (hasFields && hasGenericFields) {
		throw invalidArgument("Generic fields may be supplied only once.");
	}
	const expressions = hasFields
		? input.fields
		: hasGenericFields
			? input.genericFields
			: undefined;
	if (expressions === undefined) return {};
	if (!Array.isArray(expressions)) {
		throw invalidArgument("Generic fields must be an array.");
	}
	return parseGenericFields(expressions);
}

function applyTypedField(
	body: JsonObject,
	input: Record<string, unknown>,
	field: TypedField,
	normalize: (value: unknown) => JsonValue,
): void {
	if (!hasDefinedOwnProperty(input, field)) return;
	defineJsonProperty(body, field, normalize(input[field]));
}

function validateClearCollisions(
	body: JsonObject,
	typedFields: Set<TypedField>,
	unset: readonly UpdateUnsetField[],
	clearTags: boolean,
): void {
	const genericFields = new Set(Object.keys(body));

	for (const field of unset) {
		if (genericFields.has(field) || typedFields.has(field)) {
			throw invalidArgument(`Cannot set and clear ${field} in one update.`);
		}
	}

	if (clearTags && (genericFields.has("tags") || typedFields.has("tags"))) {
		throw invalidArgument("Cannot set and clear tags in one update.");
	}

	for (const field of ["assignee", "sprint"] as const) {
		if (typedFields.has(field) && isGenericClearValue(field, body[field])) {
			throw invalidArgument(`Cannot set and clear ${field} in one update.`);
		}
	}
	if (typedFields.has("tags") && isGenericClearValue("tags", body.tags)) {
		throw invalidArgument("Cannot set and clear tags in one update.");
	}
}

function isGenericClearValue(
	field: "assignee" | "sprint" | "tags",
	value: JsonValue | undefined,
): boolean {
	if (field === "tags") {
		return value === null || (Array.isArray(value) && value.length === 0);
	}
	return value === null;
}

function parseUnset(value: unknown): UpdateUnsetField[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw invalidArgument("unset must be an array.");
	}

	const result: UpdateUnsetField[] = [];
	for (const field of value) {
		if (field !== "assignee" && field !== "sprint") {
			throw invalidArgument("Unsupported unset field.");
		}
		if (result.includes(field)) {
			throw invalidArgument("Each unset field may be used only once.");
		}
		result.push(field);
	}
	return result;
}

function parseClearTags(value: unknown): boolean {
	if (value === undefined || value === false) return false;
	if (value === true) return true;
	throw invalidArgument("clearTags must be a boolean.");
}

function validateSummary(value: unknown): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw invalidArgument("A non-empty summary is required.");
	}
	return value;
}

function validateDescription(value: unknown): string {
	if (typeof value !== "string") {
		throw invalidArgument("description must be a string.");
	}
	return value;
}

function normalizeRequiredString(value: unknown, field: string): string {
	if (typeof value !== "string") {
		throw invalidArgument(`${field} must be a string.`);
	}
	const normalized = value.trim();
	if (normalized.length === 0) {
		throw invalidArgument(`${field} must not be empty.`);
	}
	return normalized;
}

function normalizeTags(value: unknown): string[] {
	if (!Array.isArray(value)) {
		throw invalidArgument("tags must be an array of strings.");
	}
	if (value.length === 0) {
		throw invalidArgument("tags must contain at least one tag.");
	}
	return value.map((tag) => normalizeRequiredString(tag, "tag"));
}

function validateUpdateOptions(options: Record<string, unknown>): void {
	for (const name of ["request", "controls"] as const) {
		const controls = options[name];
		if (controls !== undefined) {
			if (!isRecord(controls)) {
				throw invalidArgument(`Update ${name} must be an object.`);
			}
			validateControls(controls);
		}
	}
	validateControls(options);

	if (options.client !== undefined) {
		const client = options.client;
		if (!isRecord(client) || typeof client.updateIssue !== "function") {
			throw invalidArgument("Update client must implement updateIssue.");
		}
	}
	if (options.config !== undefined) {
		validateRuntimeTrackerConfig(options.config);
	}
}

function validateControls(value: Record<string, unknown>): void {
	if (value.headers !== undefined) {
		try {
			new Headers(value.headers as never);
		} catch {
			throw invalidArgument("Update request headers are invalid.");
		}
	}
	if (value.timeoutMs !== undefined && !isFiniteNonNegative(value.timeoutMs)) {
		throw invalidArgument("Update timeoutMs is invalid.");
	}
	for (const name of ["maxRetries", "maxRetryDelayMs"] as const) {
		if (
			value[name] !== undefined &&
			(!Number.isInteger(value[name]) || (value[name] as number) < 0)
		) {
			throw invalidArgument(`Update ${name} is invalid.`);
		}
	}
	if (value.signal !== undefined) {
		const signal = value.signal;
		if (
			!isRecord(signal) ||
			typeof signal.addEventListener !== "function" ||
			typeof signal.removeEventListener !== "function" ||
			typeof signal.aborted !== "boolean"
		) {
			throw invalidArgument("Update signal is invalid.");
		}
	}
}

function validateRuntimeTrackerConfig(
	value: unknown,
): asserts value is TrackerConfig {
	if (!isRecord(value)) throw invalidArgument("Tracker config is invalid.");
	if (typeof value.baseUrl !== "string" || !isHttpUrl(value.baseUrl)) {
		throw invalidArgument("Tracker config is invalid.");
	}
	if (
		typeof value.token !== "string" ||
		value.token.trim().length === 0 ||
		typeof value.authType !== "string"
	) {
		throw invalidArgument("Tracker config is invalid.");
	}
	if (value.authType !== "oauth" && value.authType !== "iam") {
		throw invalidArgument("Tracker config is invalid.");
	}
	for (const field of ["orgId", "cloudOrgId", "queue"] as const) {
		if (value[field] !== undefined && typeof value[field] !== "string") {
			throw invalidArgument("Tracker config is invalid.");
		}
	}
	const orgId = typeof value.orgId === "string" ? value.orgId : undefined;
	const cloudOrgId =
		typeof value.cloudOrgId === "string" ? value.cloudOrgId : undefined;
	if (
		(orgId !== undefined && orgId.trim().length === 0) ||
		(cloudOrgId !== undefined && cloudOrgId.trim().length === 0) ||
		(orgId === undefined && cloudOrgId === undefined)
	) {
		throw invalidArgument("Tracker config is invalid.");
	}
}

function mergeRequestControls(options: UpdateOptions): TrackerRequestControls {
	const result: TrackerRequestControls = {};
	copyControls(result, options.controls);
	copyControls(result, options.request);
	copyControls(result, options);
	return result;
}

function copyControls(
	result: TrackerRequestControls,
	controls: TrackerRequestControls | undefined,
): void {
	if (!controls) return;
	for (const name of [
		"headers",
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
	] as const) {
		if (controls[name] !== undefined) {
			result[name] = controls[name] as never;
		}
	}
}

function hasDefinedOwnProperty(
	input: Record<string, unknown>,
	field: string,
): boolean {
	return Object.hasOwn(input, field) && input[field] !== undefined;
}

function defineJsonProperty(
	object: JsonObject,
	key: string,
	value: JsonValue,
): void {
	Object.defineProperty(object, key, {
		configurable: true,
		enumerable: true,
		value,
		writable: true,
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const codePoint = character.codePointAt(0) ?? 0;
		if (
			(codePoint >= 0 && codePoint <= 0x1f) ||
			(codePoint >= 0x7f && codePoint <= 0x9f)
		) {
			return true;
		}
	}
	return false;
}

function hasUnpairedSurrogate(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const codeUnit = value.charCodeAt(index);
		if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				index += 1;
				continue;
			}
			return true;
		}
		if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) return true;
	}
	return false;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
