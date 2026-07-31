import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	TrackerClient,
	type TrackerRequestControls,
} from "../tracker/client.ts";
import { isValidTrackerHeaders } from "../tracker/request.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";

export type CreateInput = {
	summary?: string;
	description?: string;
	queue?: string;
	type?: string;
	priority?: string;
	assignee?: string;
	parent?: string;
	sprint?: string;
	tags?: readonly string[];
	/** Repeatable `key=value` or `key:=json` expressions. */
	fields?: readonly string[];
	/** Programmatic alias for `fields`. */
	genericFields?: readonly string[];
};

export type BuiltCreateRequest = {
	method: "POST";
	path: "/issues";
	body: JsonObject;
};

export type CreateClient = Pick<TrackerClient, "createIssue">;

export type CreateOptions = TrackerRequestControls & {
	config?: TrackerConfig;
	client?: CreateClient;
	/** Optional grouped request controls for callers that prefer this shape. */
	request?: TrackerRequestControls;
	controls?: TrackerRequestControls;
};

export type CreateRequestOptions = {
	defaultQueue?: string;
};

const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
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
 * Parse generic create fields without interpreting string RHS values. The
 * first delimiter is intentionally used so additional `=` characters remain
 * part of a string value.
 */
export function parseGenericFields(expressions: readonly string[]): JsonObject {
	if (!Array.isArray(expressions)) {
		throw invalidArgument("Generic fields must be an array.");
	}

	const result: JsonObject = {};
	for (const expression of expressions) {
		if (typeof expression !== "string") {
			throw invalidArgument("Generic field expressions must be strings.");
		}

		const parsed = parseGenericField(expression);
		if (Object.hasOwn(result, parsed.key)) {
			throw invalidArgument("Generic field keys must be unique.");
		}
		defineJsonProperty(result, parsed.key, parsed.value);
	}
	return result;
}

export function parseGenericField(expression: string): {
	key: string;
	value: JsonValue;
} {
	if (typeof expression !== "string") {
		throw invalidArgument("Generic field expressions must be strings.");
	}

	const typedDelimiter = expression.indexOf(":=");
	const equalsDelimiter = expression.indexOf("=");
	const useJson =
		typedDelimiter >= 0 &&
		(equalsDelimiter < 0 || typedDelimiter <= equalsDelimiter);
	const delimiter = useJson ? typedDelimiter : equalsDelimiter;

	if (delimiter <= 0) {
		throw invalidArgument("Generic fields must use key=value or key:=json.");
	}

	const key = expression.slice(0, delimiter);
	if (!isValidKey(key)) {
		throw invalidArgument("Generic field key is invalid.");
	}

	const rawValue = expression.slice(delimiter + (useJson ? 2 : 1));
	if (!useJson) {
		return { key, value: rawValue };
	}

	let value: unknown;
	try {
		value = JSON.parse(rawValue);
	} catch {
		throw invalidArgument("Generic JSON field value is invalid.");
	}

	return { key, value: cloneJsonValue(value) };
}

/** Build the exact Tracker create request without performing I/O. */
export function buildCreateRequest(
	input: CreateInput = {},
	options: CreateRequestOptions = {},
): BuiltCreateRequest {
	if (!isPlainRecord(input)) {
		throw invalidArgument("Create input must be an object.");
	}
	if (!isPlainRecord(options)) {
		throw invalidArgument("Create request options must be an object.");
	}

	const body = parseInputFields(input);
	const hasGenericQueue = Object.hasOwn(body, "queue");

	applyTypedField(body, input, "summary", (value) => validateSummary(value));
	applyTypedField(body, input, "description", (value) =>
		validateDescription(value),
	);
	applyTypedField(body, input, "queue", (value) =>
		normalizeRequiredString(value, "queue"),
	);
	for (const field of ["type", "priority", "assignee", "parent"] as const) {
		applyTypedField(body, input, field, (value) =>
			normalizeRequiredString(value, field),
		);
	}
	applyTypedField(body, input, "sprint", (value) => [
		normalizeRequiredString(value, "sprint"),
	]);
	applyTypedField(body, input, "tags", (value) => normalizeTags(value));

	if (
		!hasGenericQueue &&
		!hasDefinedOwnProperty(input, "queue") &&
		hasDefinedOwnProperty(options, "defaultQueue")
	) {
		defineJsonProperty(
			body,
			"queue",
			normalizeRequiredString(options.defaultQueue, "queue"),
		);
	}

	const summary = body.summary;
	if (typeof summary !== "string" || summary.trim().length === 0) {
		throw invalidArgument("A non-empty summary is required.");
	}
	const queue = body.queue;
	if (queue === undefined) {
		throw new CliError(
			"A Tracker queue is required to create an issue.",
			1,
			"CONFIG_ERROR",
		);
	}
	if (typeof queue !== "string") {
		throw invalidArgument("queue must be a string.");
	}
	const normalizedQueue = queue.trim();
	if (normalizedQueue.length === 0) {
		throw invalidArgument("queue must not be empty.");
	}
	if (normalizedQueue !== queue)
		defineJsonProperty(body, "queue", normalizedQueue);

	return { method: "POST", path: "/issues", body };
}

/** Create an issue using the same pure request builder as dry runs. */
export async function createIssue(
	input: CreateInput = {},
	options: CreateOptions = {},
): Promise<JsonObject> {
	if (!isPlainRecord(input)) {
		throw invalidArgument("Create input must be an object.");
	}
	if (!isPlainRecord(options)) {
		throw invalidArgument("Create options must be an object.");
	}
	validateCreateOptions(options);

	const config = resolveCreateConfig(input, options);
	const built = buildCreateRequest(input, {
		defaultQueue:
			config && hasDefinedOwnProperty(config, "queue")
				? config.queue
				: undefined,
	});
	const client = hasDefinedOwnProperty(options, "client")
		? options.client
		: new TrackerClient(config as TrackerConfig);
	if (client === undefined) {
		throw invalidArgument("Create client must implement createIssue.");
	}
	return client.createIssue(built.body, mergeRequestControls(options));
}

/** Read a UTF-8 description exactly, with safe user-facing failures. */
export function readDescriptionFile(path: string): string {
	if (typeof path !== "string") {
		throw invalidArgument("Description file path must be a string.");
	}
	const absolutePath = resolve(path);
	try {
		return readFileSync(absolutePath, "utf8");
	} catch {
		throw invalidArgument(
			`Unable to read description file at ${absolutePath}.`,
		);
	}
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
	if (Array.isArray(expressions)) return parseGenericFields(expressions);
	throw invalidArgument("Generic fields must be an array.");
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
	return value.map((tag) => normalizeRequiredString(tag, "tag"));
}

function resolveCreateConfig(
	input: CreateInput,
	options: CreateOptions,
): TrackerConfig | undefined {
	if (hasDefinedOwnProperty(options, "config")) {
		return sanitizeCreateConfig(options.config);
	}
	if (hasDefinedOwnProperty(options, "client") && hasExplicitQueue(input)) {
		return undefined;
	}
	return getTrackerConfig();
}

function sanitizeCreateConfig(value: unknown): TrackerConfig {
	if (!isPlainRecord(value)) {
		throw invalidArgument("Tracker config is invalid.");
	}
	for (const field of ["baseUrl", "token", "authType"] as const) {
		if (!hasDefinedOwnProperty(value, field)) {
			throw invalidArgument("Tracker config is invalid.");
		}
	}
	if (
		typeof value.baseUrl !== "string" ||
		typeof value.token !== "string" ||
		(value.authType !== "oauth" && value.authType !== "iam")
	) {
		throw invalidArgument("Tracker config is invalid.");
	}
	const config: TrackerConfig = {
		baseUrl: value.baseUrl,
		token: value.token,
		authType: value.authType,
		orgId: hasDefinedOwnProperty(value, "orgId")
			? (value.orgId as string)
			: undefined,
		cloudOrgId: hasDefinedOwnProperty(value, "cloudOrgId")
			? (value.cloudOrgId as string)
			: undefined,
		queue: hasDefinedOwnProperty(value, "queue")
			? (value.queue as string)
			: undefined,
	};
	for (const field of ["orgId", "cloudOrgId", "queue"] as const) {
		if (config[field] !== undefined && typeof config[field] !== "string") {
			throw invalidArgument("Tracker config is invalid.");
		}
	}
	return config;
}

function hasExplicitQueue(input: CreateInput): boolean {
	if (hasDefinedOwnProperty(input, "queue")) return true;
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
	if (expressions === undefined) return false;
	if (!Array.isArray(expressions)) {
		throw invalidArgument("Generic fields must be an array.");
	}
	return expressions.some(
		(expression) =>
			typeof expression === "string" &&
			(expression.startsWith("queue=") || expression.startsWith("queue:=")),
	);
}

function mergeRequestControls(options: CreateOptions): TrackerRequestControls {
	const result: TrackerRequestControls = {};
	copyRequestControls(
		result,
		hasDefinedOwnProperty(options, "controls") ? options.controls : undefined,
	);
	copyRequestControls(
		result,
		hasDefinedOwnProperty(options, "request") ? options.request : undefined,
	);
	copyRequestControls(result, options);
	return result;
}

function validateCreateOptions(options: Record<string, unknown>): void {
	for (const name of ["request", "controls"] as const) {
		if (!hasDefinedOwnProperty(options, name)) continue;
		const controls = options[name];
		if (!isPlainRecord(controls)) {
			throw invalidArgument(`Create ${name} must be an object.`);
		}
		validateRequestControls(controls);
	}
	validateRequestControls(options);
	if (
		hasDefinedOwnProperty(options, "client") &&
		(!isObjectLike(options.client) ||
			typeof options.client.createIssue !== "function")
	) {
		throw invalidArgument("Create client must implement createIssue.");
	}
}

function validateRequestControls(value: Record<string, unknown>): void {
	if (
		hasDefinedOwnProperty(value, "headers") &&
		!isValidTrackerHeaders(value.headers)
	) {
		throw invalidArgument("Create request headers are invalid.");
	}
}

function copyRequestControls(
	result: TrackerRequestControls,
	controls: Record<string, unknown> | undefined,
): void {
	if (!controls) return;
	for (const name of [
		"headers",
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
	] as const) {
		if (hasDefinedOwnProperty(controls, name)) {
			result[name] = controls[name] as never;
		}
	}
}

function isValidKey(key: string): boolean {
	return KEY_PATTERN.test(key) && !RESERVED_KEYS.has(key);
}

function cloneJsonValue(
	value: unknown,
	active = new WeakSet<object>(),
): JsonValue {
	if (value === null) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value))
			throw invalidArgument("Generic JSON value is invalid.");
		return value;
	}
	if (typeof value !== "object") {
		throw invalidArgument("Generic JSON value is invalid.");
	}
	if (active.has(value))
		throw invalidArgument("Generic JSON value is invalid.");
	active.add(value);
	try {
		if (Array.isArray(value)) {
			const result: JsonValue[] = [];
			for (let index = 0; index < value.length; index += 1) {
				if (!Object.hasOwn(value, index)) {
					throw invalidArgument("Generic JSON value is invalid.");
				}
				result.push(cloneJsonValue(value[index], active));
			}
			return result;
		}
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) {
			throw invalidArgument("Generic JSON value is invalid.");
		}
		const result: JsonObject = {};
		for (const [key, item] of Object.entries(value)) {
			defineJsonProperty(result, key, cloneJsonValue(item, active));
		}
		return result;
	} finally {
		active.delete(value);
	}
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	try {
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			return false;
		}
		const prototype = Object.getPrototypeOf(value);
		return prototype === Object.prototype || prototype === null;
	} catch {
		return false;
	}
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function hasDefinedOwnProperty(
	input: Record<string, unknown>,
	field: string,
): boolean {
	return Object.hasOwn(input, field) && input[field] !== undefined;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
