import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	isValidTrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	assertPlainDataRecord,
	buildAddWorklogRequest,
	buildDeleteWorklogRequest,
	buildEditWorklogRequest,
	buildListWorklogsRequest,
	buildSearchWorklogsRequest,
	normalizeWorklogLimit,
	readDataProperty,
	rejectUnknownKeys,
} from "./requests.ts";
import {
	type Worklog,
	worklogSchema,
	worklogsResponseSchema,
} from "./schemas.ts";
import type {
	AddWorklogInput,
	AddWorklogOptions,
	DeleteWorklogOptions,
	EditWorklogInput,
	EditWorklogOptions,
	ListWorklogsOptions,
	SearchWorklogsInput,
	SearchWorklogsOptions,
	WorklogRequestControls,
	WorklogsRequestClient,
} from "./types.ts";
import { DEFAULT_WORKLOGS_LIMIT } from "./types.ts";

const DEFAULT_MAX_READ_RETRIES = 2;

/** Adapter that keeps worklogs out of the legacy TrackerClient surface. */
export class TrackerWorklogsClient implements WorklogsRequestClient {
	readonly baseUrl: string;

	constructor(private readonly config: TrackerConfig) {
		this.baseUrl = config.baseUrl;
	}

	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response> {
		return trackerRequest(this.config, path, options) as Promise<
			T | undefined | Response
		>;
	}
}

export function createWorklogsClient(
	config: TrackerConfig,
): TrackerWorklogsClient {
	return new TrackerWorklogsClient(config);
}

/** List one issue's worklogs and cap the returned array without pagination. */
export async function listWorklogs(
	issue: string,
	options: ListWorklogsOptions = {},
): Promise<Worklog[]> {
	const normalizedOptions = assertServiceOptions(
		options,
		"List worklogs options",
		[...SHARED_SERVICE_OPTION_KEYS, "limit"],
	);
	const limit = normalizeWorklogLimit(
		getOptionValue(normalizedOptions, "limit") ?? DEFAULT_WORKLOGS_LIMIT,
	);
	const built = buildListWorklogsRequest(issue);
	const client = resolveClient(normalizedOptions);
	const result = await client.request<Worklog[]>(built.path, {
		...requestControls(normalizedOptions),
		method: built.method,
		version: "v3",
		maxRetries: readRetryCount(normalizedOptions),
		schema: worklogsResponseSchema,
	});
	return requireWorklogs(result).slice(0, limit);
}

/** Search globally using the documented read-only POST endpoint. */
export async function searchWorklogs(
	input: SearchWorklogsInput,
	options: SearchWorklogsOptions = {},
): Promise<Worklog[]> {
	const normalizedOptions = assertServiceOptions(
		options,
		"Search worklogs options",
		[...SHARED_SERVICE_OPTION_KEYS, "limit"],
	);
	const limit = normalizeWorklogLimit(
		getOptionValue(normalizedOptions, "limit") ?? DEFAULT_WORKLOGS_LIMIT,
	);
	const built = buildSearchWorklogsRequest(input);
	const client = resolveClient(normalizedOptions);
	const result = await client.request<Worklog[]>(built.path, {
		...requestControls(normalizedOptions),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: readRetryCount(normalizedOptions),
		retrySafeRead: true,
		schema: worklogsResponseSchema,
	});
	return requireWorklogs(result).slice(0, limit);
}

/** Add one worklog. Mutations are deliberately never retried. */
export async function addWorklog(
	issue: string,
	input: AddWorklogInput,
	options: AddWorklogOptions = {},
): Promise<Worklog> {
	const normalizedOptions = assertServiceOptions(
		options,
		"Add worklog options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildAddWorklogRequest(issue, input);
	const client = resolveClient(normalizedOptions);
	const result = await client.request<Worklog>(built.path, {
		...requestControls(normalizedOptions),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: worklogSchema,
	});
	return requireWorklog(result);
}

/** Edit one issue worklog. Mutations are deliberately never retried. */
export async function editWorklog(
	issue: string,
	recordId: string,
	input: EditWorklogInput,
	options: EditWorklogOptions = {},
): Promise<Worklog> {
	const normalizedOptions = assertServiceOptions(
		options,
		"Edit worklog options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildEditWorklogRequest(issue, recordId, input);
	const client = resolveClient(normalizedOptions);
	const result = await client.request<Worklog>(built.path, {
		...requestControls(normalizedOptions),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: worklogSchema,
	});
	return requireWorklog(result);
}

/** Delete one issue worklog and normalize the documented 204 response to null. */
export async function deleteWorklog(
	issue: string,
	recordId: string,
	options: DeleteWorklogOptions = {},
): Promise<null> {
	const normalizedOptions = assertServiceOptions(
		options,
		"Delete worklog options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildDeleteWorklogRequest(issue, recordId);
	const client = resolveClient(normalizedOptions);
	await client.request(built.path, {
		...requestControls(normalizedOptions),
		method: built.method,
		version: "v3",
		maxRetries: 0,
	});
	return null;
}

function resolveClient(
	options: Record<string, unknown>,
): WorklogsRequestClient {
	const injected = readDataProperty(options, "client");
	if (injected.present && injected.value !== undefined) {
		return normalizeInjectedClient(injected.value);
	}
	const configValue = readDataProperty(options, "config");
	const config =
		configValue.present && configValue.value !== undefined
			? (configValue.value as TrackerConfig)
			: getTrackerConfig();
	validateConfig(config, "Worklogs config");
	return createWorklogsClient(config);
}

function normalizeInjectedClient(value: unknown): WorklogsRequestClient {
	if (
		value === null ||
		(typeof value !== "object" && typeof value !== "function")
	) {
		throw invalidClient();
	}
	try {
		const request = readClientProperty(value, "request");
		if (!request.present || typeof request.value !== "function") {
			throw invalidClient();
		}
		const baseUrl = readClientProperty(value, "baseUrl");
		if (
			baseUrl.present &&
			baseUrl.value !== undefined &&
			typeof baseUrl.value !== "string"
		) {
			throw invalidClient();
		}
		return {
			request: Function.prototype.bind.call(
				request.value,
				value,
			) as WorklogsRequestClient["request"],
			...(baseUrl.value === undefined
				? {}
				: { baseUrl: baseUrl.value as string }),
		};
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidClient();
	}
}

function readClientProperty(
	value: object,
	key: "request" | "baseUrl",
): { present: boolean; value?: unknown } {
	let current: object | null = value as object;
	while (current !== null && current !== Object.prototype) {
		const descriptor = Object.getOwnPropertyDescriptor(current, key);
		if (descriptor !== undefined) {
			if (descriptor.get !== undefined || descriptor.set !== undefined) {
				throw invalidClient();
			}
			return { present: true, value: descriptor.value };
		}
		current = Object.getPrototypeOf(current) as object | null;
	}
	return { present: false };
}

function requestControls(
	options: Record<string, unknown>,
): WorklogRequestControls {
	const request = nestedControls(options, "request");
	const controls = nestedControls(options, "controls");
	const result = Object.create(null) as WorklogRequestControls;
	for (const key of REQUEST_CONTROL_KEYS) {
		const direct = readDataProperty(options, key);
		const fromControls = readDataProperty(controls, key);
		const fromRequest = readDataProperty(request, key);
		const value = direct.present
			? direct.value
			: fromControls.present && fromControls.value !== undefined
				? fromControls.value
				: fromRequest.value;
		if (value !== undefined) (result as Record<string, unknown>)[key] = value;
	}
	return result;
}

function nestedControls(
	options: Record<string, unknown>,
	name: "request" | "controls",
): Record<string, unknown> {
	const value = readDataProperty(options, name);
	if (!value.present || value.value === undefined) return {};
	return value.value as Record<string, unknown>;
}

function readRetryCount(options: Record<string, unknown>): number {
	const controls = requestControls(options);
	const retries = readDataProperty(controls, "maxRetries").value;
	if (retries === undefined) return DEFAULT_MAX_READ_RETRIES;
	if (
		typeof retries !== "number" ||
		!Number.isSafeInteger(retries) ||
		retries < 0
	) {
		throw invalidArgument("maxRetries must be a non-negative integer.");
	}
	return Math.min(retries, DEFAULT_MAX_READ_RETRIES);
}

function assertServiceOptions(
	value: unknown,
	label: string,
	allowedKeys: readonly string[],
): Record<string, unknown> {
	assertPlainDataRecord(value, label);
	rejectUnknownKeys(value, allowedKeys, label);
	for (const name of ["request", "controls"] as const) {
		const nested = readDataProperty(value, name);
		if (nested.present && nested.value !== undefined) {
			assertPlainDataRecord(nested.value, `${label}.${name}`);
			rejectUnknownKeys(nested.value, REQUEST_CONTROL_KEYS, `${label}.${name}`);
			validateControls(
				nested.value as Record<string, unknown>,
				`${label}.${name}`,
			);
		}
	}
	const directHeaders = readDataProperty(value, "headers");
	if (directHeaders.present)
		validateHeaders(directHeaders.value, `${label}.headers`);
	const config = readDataProperty(value, "config");
	if (config.present && config.value !== undefined)
		validateConfig(config.value, `${label}.config`);
	const baseUrl = readDataProperty(value, "baseUrl");
	if (
		baseUrl.present &&
		baseUrl.value !== undefined &&
		typeof baseUrl.value !== "string"
	) {
		throw invalidArgument(`${label}.baseUrl must be a string.`);
	}
	validateControls(value, label);
	const client = readDataProperty(value, "client");
	if (client.present && client.value !== undefined)
		normalizeInjectedClient(client.value);
	return value;
}

function validateControls(value: Record<string, unknown>, label: string): void {
	for (const key of REQUEST_CONTROL_KEYS) {
		const item = readDataProperty(value, key);
		if (!item.present || item.value === undefined) continue;
		if (key === "headers") validateHeaders(item.value, `${label}.${key}`);
		if (key === "signal" && !isAbortSignal(item.value)) {
			throw invalidArgument(`${label}.signal must be an AbortSignal.`);
		}
		if (key === "timeoutMs" || key === "maxRetryDelayMs") {
			if (!Number.isSafeInteger(item.value) || (item.value as number) < 0) {
				throw invalidArgument(
					`${label}.${key} must be a non-negative integer.`,
				);
			}
		}
		if (
			key === "maxRetries" &&
			(!Number.isSafeInteger(item.value) || (item.value as number) < 0)
		) {
			throw invalidArgument(`${label}.${key} must be a non-negative integer.`);
		}
	}
}

function validateHeaders(value: unknown, label: string): void {
	if (value === undefined) return;
	if (value instanceof Headers) {
		if (!isValidTrackerHeaders(value))
			throw invalidArgument(`${label} is invalid.`);
		return;
	}
	if (Array.isArray(value)) {
		if (Object.getPrototypeOf(value) !== Array.prototype)
			throw invalidArgument(`${label} must be a normal array.`);
		assertDataDescriptors(value, label);
		for (let index = 0; index < value.length; index += 1) {
			const pair = readDataProperty(
				value as unknown as Record<string, unknown>,
				String(index),
			);
			if (
				!pair.present ||
				!Array.isArray(pair.value) ||
				Object.getPrototypeOf(pair.value) !== Array.prototype
			) {
				throw invalidArgument(`${label} must contain string pairs.`);
			}
			assertDataDescriptors(pair.value, `${label} entry`);
			if (pair.value.length !== 2)
				throw invalidArgument(`${label} must contain string pairs.`);
			for (let item = 0; item < 2; item += 1) {
				const entry = readDataProperty(
					pair.value as unknown as Record<string, unknown>,
					String(item),
				);
				if (!entry.present || typeof entry.value !== "string")
					throw invalidArgument(`${label} must contain string pairs.`);
			}
		}
		if (!isValidTrackerHeaders(value))
			throw invalidArgument(`${label} is invalid.`);
		return;
	}
	assertPlainDataRecord(value, label);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string")
			throw invalidArgument(`${label} contains an invalid key.`);
		const item = readDataProperty(value, key);
		if (!item.present || typeof item.value !== "string")
			throw invalidArgument(`${label} values must be strings.`);
	}
	if (!isValidTrackerHeaders(value))
		throw invalidArgument(`${label} is invalid.`);
}

function assertDataDescriptors(value: object, label: string): void {
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidArgument(`${label} must contain data properties.`);
		}
	}
}

function validateConfig(value: unknown, label: string): void {
	assertSafePlainRecord(value, label);
	const allowed = new Set([
		"baseUrl",
		"token",
		"authType",
		"orgId",
		"cloudOrgId",
		"queue",
		"boardId",
		"statusMap",
	]);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || !allowed.has(key)) {
			throw invalidArgument(`${label} contains unsupported properties.`);
		}
	}
	const baseUrl = readDataProperty(value, "baseUrl");
	const token = readDataProperty(value, "token");
	const authType = readDataProperty(value, "authType");
	const orgId = readDataProperty(value, "orgId");
	const cloudOrgId = readDataProperty(value, "cloudOrgId");
	const queue = readDataProperty(value, "queue");
	const boardId = readDataProperty(value, "boardId");
	const statusMap = readDataProperty(value, "statusMap");
	if (!baseUrl.present || !isSafeBaseUrl(baseUrl.value)) {
		throw invalidArgument(`${label} base URL is invalid.`);
	}
	if (!token.present || !isSafeConfigString(token.value, false)) {
		throw invalidArgument(`${label} token is invalid.`);
	}
	if (
		!authType.present ||
		(authType.value !== "oauth" && authType.value !== "iam")
	) {
		throw invalidArgument(`${label} auth type is invalid.`);
	}
	if (
		(!orgId.present || orgId.value === undefined) &&
		(!cloudOrgId.present || cloudOrgId.value === undefined)
	) {
		throw invalidArgument(`${label} organization ID is required.`);
	}
	if (
		orgId.present &&
		orgId.value !== undefined &&
		!isSafeConfigString(orgId.value)
	) {
		throw invalidArgument(`${label} organization ID is invalid.`);
	}
	if (
		cloudOrgId.present &&
		cloudOrgId.value !== undefined &&
		!isSafeConfigString(cloudOrgId.value)
	) {
		throw invalidArgument(`${label} cloud organization ID is invalid.`);
	}
	if (
		queue.present &&
		queue.value !== undefined &&
		!isSafeConfigString(queue.value)
	) {
		throw invalidArgument(`${label} queue is invalid.`);
	}
	if (
		boardId.present &&
		boardId.value !== undefined &&
		(!Number.isSafeInteger(boardId.value) || (boardId.value as number) < 1)
	) {
		throw invalidArgument(`${label} board ID is invalid.`);
	}
	if (statusMap.present && statusMap.value !== undefined) {
		assertSafePlainRecord(statusMap.value, `${label}.statusMap`);
		for (const key of Reflect.ownKeys(statusMap.value)) {
			if (typeof key !== "string" || !isSafeConfigString(key)) {
				throw invalidArgument(`${label} status map is invalid.`);
			}
			const item = readDataProperty(statusMap.value, key);
			if (!item.present || !isSafeConfigString(item.value)) {
				throw invalidArgument(`${label} status map is invalid.`);
			}
		}
	}
}

function assertSafePlainRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	try {
		assertPlainDataRecord(value, label);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidArgument(`${label} is invalid.`);
	}
}

function isAbortSignal(value: unknown): value is AbortSignal {
	try {
		return typeof AbortSignal !== "undefined" && value instanceof AbortSignal;
	} catch {
		return false;
	}
}

function isSafeBaseUrl(value: unknown): value is string {
	if (!isSafeConfigString(value, false)) return false;
	try {
		const parsed = new URL(value);
		return (
			(parsed.protocol === "http:" || parsed.protocol === "https:") &&
			parsed.username === "" &&
			parsed.password === "" &&
			parsed.hostname !== ""
		);
	} catch {
		return false;
	}
}

function isSafeConfigString(
	value: unknown,
	allowWhitespace = false,
): value is string {
	if (typeof value !== "string" || value.length === 0) return false;
	if (!allowWhitespace && value.trim() === "") return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f))
			return false;
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				index += 1;
				continue;
			}
			return false;
		}
		if (code >= 0xdc00 && code <= 0xdfff) return false;
	}
	return true;
}

function getOptionValue(
	options: Record<string, unknown>,
	key: string,
): unknown {
	return readDataProperty(options, key).value;
}

function requireWorklogs(value: unknown): Worklog[] {
	const parsed = worklogsResponseSchema.safeParse(value);
	if (!parsed.success) throw invalidResponse();
	return parsed.data;
}

function requireWorklog(value: unknown): Worklog {
	const parsed = worklogSchema.safeParse(value);
	if (!parsed.success) throw invalidResponse();
	return parsed.data;
}

function invalidResponse(): CliError {
	return new CliError("Tracker worklog response was invalid.", 1, "API_ERROR");
}

function invalidClient(): CliError {
	return new CliError(
		"Injected worklogs client must expose a callable request method and an optional string baseUrl.",
		1,
		"INVALID_ARGUMENT",
	);
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}

const SHARED_SERVICE_OPTION_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
	"config",
	"client",
	"request",
	"controls",
	"baseUrl",
] as const;

const REQUEST_CONTROL_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
] as const;
