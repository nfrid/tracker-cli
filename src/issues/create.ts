import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	TrackerClient,
	type TrackerRequestControls,
} from "../tracker/client.ts";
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
	if (!isRecord(input)) {
		throw invalidArgument("Create input must be an object.");
	}
	if (!isRecord(options)) {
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
		input.queue === undefined &&
		options.defaultQueue !== undefined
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
	if (!isRecord(input)) {
		throw invalidArgument("Create input must be an object.");
	}
	if (!isRecord(options)) {
		throw invalidArgument("Create options must be an object.");
	}

	const config = resolveCreateConfig(input, options);
	const built = buildCreateRequest(input, { defaultQueue: config?.queue });
	const client = options.client ?? new TrackerClient(config as TrackerConfig);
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
	const expressions = input.fields ?? input.genericFields;
	if (expressions === undefined) return {};
	if (input.fields !== undefined && input.genericFields !== undefined) {
		throw invalidArgument("Generic fields may be supplied only once.");
	}
	if (Array.isArray(expressions)) return parseGenericFields(expressions);
	throw invalidArgument("Generic fields must be an array.");
}

function applyTypedField(
	body: JsonObject,
	input: Record<string, unknown>,
	field: TypedField,
	normalize: (value: unknown) => JsonValue,
): void {
	if (input[field] === undefined) return;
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
	if (options.config !== undefined) return options.config;
	if (options.client !== undefined && hasExplicitQueue(input)) return undefined;
	return getTrackerConfig();
}

function hasExplicitQueue(input: CreateInput): boolean {
	if (input.queue !== undefined) return true;
	const expressions = input.fields ?? input.genericFields;
	if (!Array.isArray(expressions)) return false;
	return expressions.some(
		(expression) =>
			typeof expression === "string" &&
			(expression.startsWith("queue=") || expression.startsWith("queue:=")),
	);
}

function mergeRequestControls(options: CreateOptions): TrackerRequestControls {
	const {
		config: _config,
		client: _client,
		request,
		controls,
		...direct
	} = options;
	return { ...controls, ...request, ...direct };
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
