import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import {
	type TrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	assertPlainDataRecord,
	buildClearIssueSprintsRequest,
	buildGetSprintRequest,
	buildListBoardSprintsRequest,
	buildReplaceIssueSprintsRequest,
	normalizeSprintLimit,
	readDataProperty,
	rejectUnknownKeys,
} from "./requests.ts";
import {
	type IssueSprintsResponse,
	issueSprintsResponseSchema,
	type Sprint,
	sprintResponseSchema,
	sprintsResponseSchema,
} from "./schemas.ts";
import type {
	ClearIssueSprintsOptions,
	GetSprintOptions,
	ListBoardSprintsOptions,
	ReplaceIssueSprintsOptions,
	SprintRequestControls,
	SprintsRequestClient,
} from "./types.ts";
import { DEFAULT_SPRINTS_LIMIT, MAX_SPRINTS_LIMIT } from "./types.ts";

const DEFAULT_MAX_READ_RETRIES = 2;
const SERVICE_OPTION_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
	"config",
	"client",
	"request",
	"controls",
] as const;
const REQUEST_CONTROL_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
] as const;

/** A v3-only adapter that leaves the legacy TrackerClient unchanged. */
export class TrackerSprintClient implements SprintsRequestClient {
	readonly baseUrl: string;
	private readonly config: TrackerConfig;

	constructor(config: TrackerConfig) {
		this.config = snapshotTrackerConfig(config, "Sprints config");
		this.baseUrl = this.config.baseUrl;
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

export function createSprintClient(config: TrackerConfig): TrackerSprintClient {
	return new TrackerSprintClient(config);
}

export async function listBoardSprints(
	boardId: string | number,
	options: ListBoardSprintsOptions = {},
): Promise<Sprint[]> {
	const normalized = assertServiceOptions(
		options,
		"List board sprints options",
		true,
	);
	const limit = normalizeSprintLimit(
		getOptionValue(normalized, "limit") ?? DEFAULT_SPRINTS_LIMIT,
	);
	const built = buildListBoardSprintsRequest(boardId);
	const client = resolveClient(normalized);
	const result = await requestSafely(client, built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		maxRetries: readRetryCount(normalized),
		schema: sprintsResponseSchema,
	});
	const sprints = requireSprints(result);
	if (sprints.length > MAX_SPRINTS_LIMIT) throw invalidResponse();
	return sprints.slice(0, limit);
}

export async function getSprint(
	sprintId: string,
	options: GetSprintOptions = {},
): Promise<Sprint> {
	const normalized = assertServiceOptions(options, "Get sprint options");
	const built = buildGetSprintRequest(sprintId);
	const client = resolveClient(normalized);
	const result = await requestSafely(client, built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		maxRetries: readRetryCount(normalized),
		schema: sprintResponseSchema,
	});
	return requireSprint(result);
}

export async function replaceIssueSprints(
	issue: string,
	sprintIds: readonly string[],
	options: ReplaceIssueSprintsOptions = {},
): Promise<IssueSprintsResponse> {
	const normalized = assertServiceOptions(
		options,
		"Replace issue sprints options",
	);
	const built = buildReplaceIssueSprintsRequest(issue, sprintIds);
	const client = resolveClient(normalized);
	const result = await requestSafely(client, built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: issueSprintsResponseSchema,
	});
	return requireIssue(result);
}

export async function clearIssueSprints(
	issue: string,
	options: ClearIssueSprintsOptions = {},
): Promise<IssueSprintsResponse> {
	const normalized = assertServiceOptions(
		options,
		"Clear issue sprints options",
	);
	const built = buildClearIssueSprintsRequest(issue);
	const client = resolveClient(normalized);
	const result = await requestSafely(client, built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: issueSprintsResponseSchema,
	});
	return requireIssue(result);
}

async function requestSafely<T>(
	client: SprintsRequestClient,
	path: string,
	options: TrackerRequestOptions<T>,
): Promise<T | undefined | Response> {
	try {
		return await client.request<T>(path, options);
	} catch (error) {
		if (
			error instanceof TrackerApiError &&
			(error.code === "INVALID_RESPONSE" || error.code === "PARSE_ERROR")
		)
			throw invalidResponse();
		if (error instanceof Error && error.name === "ZodError")
			throw invalidResponse();
		throw error;
	}
}

function resolveClient(options: Record<string, unknown>): SprintsRequestClient {
	const injected = readDataProperty(options, "client");
	if (injected.present && injected.value !== undefined) {
		return normalizeInjectedClient(injected.value);
	}
	const configValue = readDataProperty(options, "config");
	const config =
		configValue.present && configValue.value !== undefined
			? (configValue.value as TrackerConfig)
			: getTrackerConfig();
	return createSprintClient(config);
}

function normalizeInjectedClient(value: unknown): SprintsRequestClient {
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
			) as SprintsRequestClient["request"],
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
	let current: object | null = value;
	while (current !== null && current !== Object.prototype) {
		const descriptor = Object.getOwnPropertyDescriptor(current, key);
		if (descriptor !== undefined) {
			if (descriptor.get !== undefined || descriptor.set !== undefined)
				throw invalidClient();
			return { present: true, value: descriptor.value };
		}
		current = Object.getPrototypeOf(current) as object | null;
	}
	return { present: false };
}

function requestControls(
	options: Record<string, unknown>,
): SprintRequestControls {
	const result = Object.create(null) as SprintRequestControls;
	for (const key of REQUEST_CONTROL_KEYS) {
		const item = readDataProperty(options, key);
		if (item.present && item.value !== undefined)
			(result as Record<string, unknown>)[key] = item.value;
	}
	return result;
}

function readRetryCount(options: Record<string, unknown>): number {
	const retries = readDataProperty(
		requestControls(options),
		"maxRetries",
	).value;
	if (retries === undefined) return DEFAULT_MAX_READ_RETRIES;
	if (!Number.isSafeInteger(retries) || (retries as number) < 0)
		throw invalidArgument("maxRetries must be a non-negative integer.");
	return Math.min(retries as number, DEFAULT_MAX_READ_RETRIES);
}

function assertServiceOptions(
	value: unknown,
	label: string,
	allowLimit = false,
): Record<string, unknown> {
	assertPlainDataRecord(value, label);
	rejectUnknownKeys(
		value,
		allowLimit ? [...SERVICE_OPTION_KEYS, "limit"] : SERVICE_OPTION_KEYS,
		label,
	);
	const direct = snapshotControlRecord(value, label, allowLimit, false);
	const request = snapshotNestedControls(value, "request", label);
	const controls = snapshotNestedControls(value, "controls", label);
	const normalized = Object.create(null) as Record<string, unknown>;
	for (const key of REQUEST_CONTROL_KEYS) {
		const fromDirect = readDataProperty(direct, key);
		const fromControls = readDataProperty(controls, key);
		const fromRequest = readDataProperty(request, key);
		const chosen =
			fromDirect.present && fromDirect.value !== undefined
				? fromDirect.value
				: fromControls.present && fromControls.value !== undefined
					? fromControls.value
					: fromRequest.value;
		if (chosen !== undefined) normalized[key] = chosen;
	}
	const config = readDataProperty(value, "config");
	if (config.present && config.value !== undefined) {
		normalized.config = snapshotTrackerConfig(config.value, `${label}.config`);
	}
	const client = readDataProperty(value, "client");
	if (client.present && client.value !== undefined) {
		normalizeInjectedClient(client.value);
		normalized.client = client.value;
	}
	if (allowLimit) {
		const limit = readDataProperty(value, "limit");
		if (limit.present && limit.value !== undefined) {
			normalizeSprintLimit(limit.value);
			normalized.limit = limit.value;
		}
	}
	return normalized;
}

function snapshotNestedControls(
	value: Record<string, unknown>,
	name: "request" | "controls",
	label: string,
): Record<string, unknown> {
	const nested = readDataProperty(value, name);
	if (!nested.present || nested.value === undefined)
		return Object.create(null) as Record<string, unknown>;
	return snapshotControlRecord(nested.value, `${label}.${name}`);
}

function snapshotControlRecord(
	value: unknown,
	label: string,
	allowLimit = false,
	strict = true,
): Record<string, unknown> {
	assertPlainDataRecord(value, label);
	if (strict)
		rejectUnknownKeys(
			value,
			allowLimit ? [...REQUEST_CONTROL_KEYS, "limit"] : REQUEST_CONTROL_KEYS,
			label,
		);
	const result = Object.create(null) as Record<string, unknown>;
	for (const key of REQUEST_CONTROL_KEYS) {
		const item = readDataProperty(value, key);
		if (!item.present) continue;
		if (key === "headers" && item.value !== undefined)
			result[key] = snapshotHeaders(item.value, `${label}.${key}`);
		else {
			validateControl(key, item.value, label);
			result[key] = item.value;
		}
	}
	return result;
}

function validateControl(key: string, value: unknown, label: string): void {
	if (key === "signal" && value !== undefined && !isAbortSignal(value))
		throw invalidArgument(`${label}.signal must be an AbortSignal.`);
	if (
		(key === "timeoutMs" ||
			key === "maxRetryDelayMs" ||
			key === "maxRetries") &&
		value !== undefined &&
		(!Number.isSafeInteger(value) || (value as number) < 0)
	)
		throw invalidArgument(`${label}.${key} must be a non-negative integer.`);
}

function snapshotHeaders(value: unknown, label: string): TrackerHeaders {
	try {
		if (value instanceof Headers) {
			const result: Array<[string, string]> = [];
			Headers.prototype.forEach.call(
				value,
				(headerValue: string, name: string) => {
					rejectAuthHeader(name, label);
					assertSafeHeaderString(name, label);
					assertSafeHeaderString(headerValue, label);
					result.push([name, headerValue]);
				},
			);
			return makeHeaders(result, label);
		}
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype)
				throw invalidArgument(`${label} must be a normal array.`);
			const captured = captureHeaderArray(value, label);
			return makeHeaders(captured, label);
		}
		if (value === null || typeof value !== "object")
			throw invalidArgument(`${label} is invalid.`);
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null)
			throw invalidArgument(`${label} must be a plain object.`);
		const result: Array<[string, string]> = [];
		const keys = Reflect.ownKeys(value);
		for (const key of keys) {
			if (typeof key !== "string" || key === "toJSON")
				throw invalidArgument(`${label} contains an invalid key.`);
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor === undefined || !("value" in descriptor))
				throw invalidArgument(`${label} must contain data properties.`);
			rejectAuthHeader(key, label);
			assertSafeHeaderString(key, label);
			assertSafeHeaderString(descriptor.value, label);
			result.push([key, descriptor.value]);
		}
		return makeHeaders(result, label);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidArgument(`${label} is invalid.`);
	}
}

function captureHeaderArray(
	value: unknown[],
	label: string,
): Array<[string, string]> {
	const keys = Reflect.ownKeys(value);
	const descriptors = new Map<PropertyKey, PropertyDescriptor>();
	for (const key of keys) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined) throw invalidArgument(`${label} is invalid.`);
		descriptors.set(key, descriptor);
	}
	const lengthDescriptor = descriptors.get("length");
	if (
		lengthDescriptor === undefined ||
		!("value" in lengthDescriptor) ||
		!Number.isSafeInteger(lengthDescriptor.value) ||
		(lengthDescriptor.value as number) < 0
	)
		throw invalidArgument(`${label} has an invalid length.`);
	const length = lengthDescriptor.value as number;
	for (const key of keys) {
		if (
			typeof key !== "string" ||
			(key !== "length" &&
				(!/^\d+$/.test(key) ||
					String(Number(key)) !== key ||
					Number(key) >= length))
		)
			throw invalidArgument(`${label} contains an invalid property.`);
	}
	const result: Array<[string, string]> = [];
	for (let index = 0; index < length; index += 1) {
		const descriptor = descriptors.get(String(index));
		if (descriptor === undefined || !("value" in descriptor))
			throw invalidArgument(`${label} must be dense.`);
		const pair = descriptor.value;
		if (!Array.isArray(pair) || Object.getPrototypeOf(pair) !== Array.prototype)
			throw invalidArgument(`${label} must contain string pairs.`);
		const pairKeys = Reflect.ownKeys(pair);
		const pairDescriptors = new Map<PropertyKey, PropertyDescriptor>();
		for (const key of pairKeys) {
			const item = Object.getOwnPropertyDescriptor(pair, key);
			if (item === undefined) throw invalidArgument(`${label} is invalid.`);
			pairDescriptors.set(key, item);
		}
		const pairLength = pairDescriptors.get("length");
		if (
			pairLength === undefined ||
			!("value" in pairLength) ||
			pairLength.value !== 2 ||
			pairKeys.some(
				(key) =>
					typeof key !== "string" ||
					(key !== "length" && key !== "0" && key !== "1"),
			)
		)
			throw invalidArgument(`${label} must contain string pairs.`);
		const first = pairDescriptors.get("0");
		const second = pairDescriptors.get("1");
		if (
			first === undefined ||
			second === undefined ||
			!("value" in first) ||
			!("value" in second)
		)
			throw invalidArgument(`${label} must contain string pairs.`);
		const name = first.value;
		const headerValue = second.value;
		rejectAuthHeader(name, label);
		assertSafeHeaderString(name, label);
		assertSafeHeaderString(headerValue, label);
		result.push([name, headerValue]);
	}
	return result;
}

function makeHeaders(
	value: Array<[string, string]>,
	label: string,
): Array<[string, string]> {
	try {
		new Headers(value);
		return value.map(([name, headerValue]) => [name, headerValue]);
	} catch {
		throw invalidArgument(`${label} is invalid.`);
	}
}

function assertSafeHeaderString(
	value: unknown,
	label: string,
): asserts value is string {
	if (typeof value !== "string") throw invalidArgument(`${label} is invalid.`);
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
			throw invalidArgument(`${label} is invalid.`);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) index += 1;
			else throw invalidArgument(`${label} is invalid.`);
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			throw invalidArgument(`${label} is invalid.`);
		}
	}
}

function rejectAuthHeader(
	name: unknown,
	label: string,
): asserts name is string {
	if (
		typeof name !== "string" ||
		[
			"authorization",
			"proxy-authorization",
			"x-org-id",
			"x-cloud-org-id",
		].includes(name.toLowerCase())
	)
		throw invalidArgument(`${label} contains an authentication header.`);
}

function snapshotTrackerConfig(value: unknown, label: string): TrackerConfig {
	try {
		if (value === null || typeof value !== "object" || Array.isArray(value))
			throw invalidArgument(`${label} is invalid.`);
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null)
			throw invalidArgument(`${label} is invalid.`);
		const keys = Reflect.ownKeys(value);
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
		const descriptors = new Map<PropertyKey, PropertyDescriptor>();
		for (const key of keys) {
			if (typeof key !== "string" || !allowed.has(key))
				throw invalidArgument(`${label} contains unsupported properties.`);
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor === undefined || !("value" in descriptor))
				throw invalidArgument(`${label} must contain data properties.`);
			descriptors.set(key, descriptor);
		}
		const required = (key: string): unknown => descriptors.get(key)?.value;
		const baseUrl = required("baseUrl");
		const token = required("token");
		const authType = required("authType");
		if (!isSafeBaseUrl(baseUrl) || (baseUrl as string).trim() !== baseUrl)
			throw invalidArgument(`${label} base URL is invalid.`);
		if (!isSafeConfigString(token, false))
			throw invalidArgument(`${label} token is invalid.`);
		if (authType !== "oauth" && authType !== "iam")
			throw invalidArgument(`${label} auth type is invalid.`);
		const orgId = required("orgId");
		const cloudOrgId = required("cloudOrgId");
		if (orgId === undefined && cloudOrgId === undefined)
			throw invalidArgument(`${label} organization ID is required.`);
		for (const [name, item] of [
			["orgId", orgId],
			["cloudOrgId", cloudOrgId],
		] as const) {
			if (item !== undefined && !isSafeConfigString(item))
				throw invalidArgument(`${label} ${name} is invalid.`);
		}
		const queue = required("queue");
		if (queue !== undefined && !isSafeConfigString(queue))
			throw invalidArgument(`${label} queue is invalid.`);
		const board = required("boardId");
		if (
			board !== undefined &&
			(!Number.isSafeInteger(board) || (board as number) <= 0)
		)
			throw invalidArgument(`${label} board ID is invalid.`);
		const status = required("statusMap");
		const result = Object.create(null) as Record<string, unknown>;
		for (const key of keys as string[]) {
			result[key] =
				key === "statusMap" && status !== undefined
					? snapshotStatusMap(status, label)
					: descriptors.get(key)?.value;
		}
		return result as TrackerConfig;
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidArgument(`${label} is invalid.`);
	}
}

function snapshotStatusMap(
	value: unknown,
	label: string,
): Record<string, string> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		throw invalidArgument(`${label} status map is invalid.`);
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null)
		throw invalidArgument(`${label} status map is invalid.`);
	const result = Object.create(null) as Record<string, string>;
	const keys = Reflect.ownKeys(value);
	for (const key of keys) {
		if (typeof key !== "string" || !isSafeConfigString(key))
			throw invalidArgument(`${label} status map is invalid.`);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (
			descriptor === undefined ||
			!("value" in descriptor) ||
			!isSafeConfigString(descriptor.value)
		)
			throw invalidArgument(`${label} status map is invalid.`);
		result[key] = descriptor.value;
	}
	return result;
}

function isSafeBaseUrl(value: unknown): value is string {
	if (!isSafeConfigString(value, false)) return false;
	try {
		const url = new URL(value);
		return (
			(url.protocol === "http:" || url.protocol === "https:") &&
			url.username === "" &&
			url.password === "" &&
			url.hostname !== ""
		);
	} catch {
		return false;
	}
}

function isSafeConfigString(
	value: unknown,
	allowWhitespace = false,
): value is string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		(!allowWhitespace && value.trim() === "")
	)
		return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) index += 1;
			else return false;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
	}
	return true;
}

function isAbortSignal(value: unknown): value is AbortSignal {
	try {
		return typeof AbortSignal !== "undefined" && value instanceof AbortSignal;
	} catch {
		return false;
	}
}

function getOptionValue(
	options: Record<string, unknown>,
	key: string,
): unknown {
	return readDataProperty(options, key).value;
}

function requireSprints(value: unknown): Sprint[] {
	try {
		const safe = cloneSafeJson(value);
		const parsed = sprintsResponseSchema.parse(safe);
		if (!Array.isArray(parsed)) throw invalidResponse();
		if (parsed.length > MAX_SPRINTS_LIMIT) throw invalidResponse();
		for (const sprint of parsed) validateSprintResponse(sprint);
		return parsed;
	} catch {
		throw invalidResponse();
	}
}
function requireSprint(value: unknown): Sprint {
	try {
		const parsed = sprintResponseSchema.parse(cloneSafeJson(value));
		validateSprintResponse(parsed);
		return parsed;
	} catch {
		throw invalidResponse();
	}
}
function requireIssue(value: unknown): IssueSprintsResponse {
	try {
		const safe = cloneSafeJson(value);
		if (!isPlainSafeRecord(safe)) throw invalidResponse();
		validateIssueResponse(safe);
		return issueSprintsResponseSchema.parse(safe);
	} catch {
		throw invalidResponse();
	}
}

function validateSprintResponse(value: Sprint): void {
	validateResponseIdentifier(value.id);
}

function validateIssueResponse(value: Record<string, unknown>): void {
	const hasId = Object.hasOwn(value, "id");
	const hasKey = Object.hasOwn(value, "key");
	if (!hasId && !hasKey) throw invalidResponse();
	if (hasId) validateResponseIdentifier(value.id);
	if (hasKey) {
		if (typeof value.key !== "string") throw invalidResponse();
		validateOpaqueResponseString(value.key);
	}
	if (Object.hasOwn(value, "sprint")) {
		if (!Array.isArray(value.sprint)) throw invalidResponse();
		for (const reference of value.sprint) {
			if (!isPlainSafeRecord(reference) || !Object.hasOwn(reference, "id"))
				throw invalidResponse();
			validateResponseIdentifier(reference.id);
		}
	}
}

function validateResponseIdentifier(value: unknown): void {
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value) || value < 0) throw invalidResponse();
		return;
	}
	if (typeof value === "string") {
		validateOpaqueResponseString(value);
		return;
	}
	throw invalidResponse();
}

function validateOpaqueResponseString(value: string): void {
	if (value.trim() === "" || value === "." || value === "..")
		throw invalidResponse();
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) throw invalidResponse();
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) index += 1;
			else throw invalidResponse();
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			throw invalidResponse();
		}
	}
}

function cloneSafeJson(
	value: unknown,
	active = new WeakSet<object>(),
): unknown {
	if (value === null || typeof value === "boolean") return value;
	if (typeof value === "string") {
		assertSafeResponseString(value);
		return value;
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw invalidResponse();
		return value;
	}
	if (typeof value !== "object" || active.has(value)) throw invalidResponse();
	active.add(value);
	try {
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype)
				throw invalidResponse();
			const keys = Reflect.ownKeys(value);
			const descriptors = captureDescriptors(value, keys);
			const lengthDescriptor = descriptors.get("length");
			if (
				lengthDescriptor === undefined ||
				!("value" in lengthDescriptor) ||
				!Number.isSafeInteger(lengthDescriptor.value) ||
				(lengthDescriptor.value as number) < 0
			)
				throw invalidResponse();
			const length = lengthDescriptor.value as number;
			for (const key of keys) {
				if (
					typeof key !== "string" ||
					(key !== "length" &&
						(!/^\d+$/.test(key) ||
							String(Number(key)) !== key ||
							Number(key) >= length))
				)
					throw invalidResponse();
			}
			const result: unknown[] = [];
			for (let index = 0; index < length; index += 1) {
				const descriptor = descriptors.get(String(index));
				if (descriptor === undefined || !("value" in descriptor))
					throw invalidResponse();
				result.push(cloneSafeJson(descriptor.value, active));
			}
			return result;
		}
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null)
			throw invalidResponse();
		const keys = Reflect.ownKeys(value);
		const descriptors = captureDescriptors(value, keys);
		const result = Object.create(null) as Record<string, unknown>;
		for (const key of keys) {
			if (typeof key !== "string" || key === "toJSON") throw invalidResponse();
			const descriptor = descriptors.get(key);
			if (descriptor === undefined || !("value" in descriptor))
				throw invalidResponse();
			result[key] = cloneSafeJson(descriptor.value, active);
		}
		return result;
	} finally {
		active.delete(value);
	}
}

function captureDescriptors(
	value: object,
	keys: readonly PropertyKey[],
): Map<PropertyKey, PropertyDescriptor> {
	const descriptors = new Map<PropertyKey, PropertyDescriptor>();
	for (const key of keys) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined) throw invalidResponse();
		descriptors.set(key, descriptor);
	}
	return descriptors;
}

function isPlainSafeRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function assertSafeResponseString(value: string): void {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) index += 1;
			else throw invalidResponse();
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			throw invalidResponse();
		}
	}
}

function invalidResponse(): CliError {
	return new CliError("Tracker sprint response was invalid.", 1, "API_ERROR");
}
function invalidClient(): CliError {
	return new CliError(
		"Injected sprints client must expose a callable request method and an optional string baseUrl.",
		1,
		"INVALID_ARGUMENT",
	);
}
function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
