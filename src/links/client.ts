import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	isValidTrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	assertPlainDataRecord,
	buildAddIssueLinkRequest,
	buildDeleteIssueLinkRequest,
	buildListIssueLinksRequest,
	normalizeIssueLinkLimit,
	readDataProperty,
	rejectUnknownKeys,
} from "./requests.ts";
import {
	type IssueLink,
	issueLinkSchema,
	issueLinksResponseSchema,
} from "./schemas.ts";
import type {
	AddIssueLinkInput,
	AddIssueLinkOptions,
	DeleteIssueLinkOptions,
	IssueLinkRequestControls,
	LinksRequestClient,
	ListIssueLinksOptions,
} from "./types.ts";
import { DEFAULT_ISSUE_LINKS_LIMIT } from "./types.ts";

const DEFAULT_MAX_READ_RETRIES = 2;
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

/** Adapter that keeps issue links out of the legacy TrackerClient surface. */
export class TrackerIssueLinksClient implements LinksRequestClient {
	readonly baseUrl: string;

	constructor(private readonly config: TrackerConfig) {
		validateConfig(config, "Issue links config");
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

export function createIssueLinksClient(
	config: TrackerConfig,
): TrackerIssueLinksClient {
	return new TrackerIssueLinksClient(config);
}
export const createLinksClient = createIssueLinksClient;
export const TrackerLinksClient = TrackerIssueLinksClient;

export async function listIssueLinks(
	issue: string,
	options: ListIssueLinksOptions = {},
): Promise<IssueLink[]> {
	const normalized = assertServiceOptions(options, "List issue links options", [
		...SHARED_SERVICE_OPTION_KEYS,
		"limit",
	]);
	const limit = normalizeIssueLinkLimit(
		getOptionValue(normalized, "limit") ?? DEFAULT_ISSUE_LINKS_LIMIT,
	);
	const built = buildListIssueLinksRequest(issue);
	const client = resolveClient(normalized);
	const result = await client.request<IssueLink[]>(built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		maxRetries: readRetryCount(normalized),
		schema: issueLinksResponseSchema,
	});
	return requireLinks(result).slice(0, limit);
}

export async function addIssueLink(
	issue: string,
	input: AddIssueLinkInput,
	options: AddIssueLinkOptions = {},
): Promise<IssueLink> {
	const normalized = assertServiceOptions(
		options,
		"Add issue link options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildAddIssueLinkRequest(issue, input);
	const client = resolveClient(normalized);
	const result = await client.request<IssueLink>(built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: issueLinkSchema,
	});
	return requireLink(result);
}

export async function deleteIssueLink(
	issue: string,
	linkId: string,
	options: DeleteIssueLinkOptions = {},
): Promise<null> {
	const normalized = assertServiceOptions(
		options,
		"Delete issue link options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildDeleteIssueLinkRequest(issue, linkId);
	const client = resolveClient(normalized);
	await client.request(built.path, {
		...requestControls(normalized),
		method: built.method,
		version: "v3",
		maxRetries: 0,
	});
	return null;
}

function resolveClient(options: Record<string, unknown>): LinksRequestClient {
	const injected = readDataProperty(options, "client");
	if (injected.present && injected.value !== undefined) {
		return normalizeInjectedClient(injected.value);
	}
	const configValue = readDataProperty(options, "config");
	const config =
		configValue.present && configValue.value !== undefined
			? (configValue.value as TrackerConfig)
			: getTrackerConfig();
	validateConfig(config, "Issue links config");
	return createIssueLinksClient(config);
}

function normalizeInjectedClient(value: unknown): LinksRequestClient {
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
			) as LinksRequestClient["request"],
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
): IssueLinkRequestControls {
	const request = nestedControls(options, "request");
	const controls = nestedControls(options, "controls");
	const result = Object.create(null) as IssueLinkRequestControls;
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
	return value.present && value.value !== undefined
		? (value.value as Record<string, unknown>)
		: Object.create(null);
}

function readRetryCount(options: Record<string, unknown>): number {
	const retries = readDataProperty(
		requestControls(options),
		"maxRetries",
	).value;
	if (retries === undefined) return DEFAULT_MAX_READ_RETRIES;
	if (!Number.isSafeInteger(retries) || (retries as number) < 0) {
		throw invalidArgument("maxRetries must be a non-negative integer.");
	}
	return Math.min(retries as number, DEFAULT_MAX_READ_RETRIES);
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
			validateControls(nested.value, `${label}.${name}`);
		}
	}
	const config = readDataProperty(value, "config");
	if (config.present && config.value !== undefined)
		validateConfig(config.value, `${label}.config`);
	const baseUrl = readDataProperty(value, "baseUrl");
	if (
		baseUrl.present &&
		baseUrl.value !== undefined &&
		!isSafeBaseUrl(baseUrl.value)
	)
		throw invalidArgument(`${label}.baseUrl is invalid.`);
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
		if (key === "signal" && !isAbortSignal(item.value))
			throw invalidArgument(`${label}.signal must be an AbortSignal.`);
		if (key === "timeoutMs" || key === "maxRetryDelayMs") {
			if (!Number.isSafeInteger(item.value) || (item.value as number) < 0)
				throw invalidArgument(
					`${label}.${key} must be a non-negative integer.`,
				);
		}
		if (key === "maxRetries") {
			if (!Number.isSafeInteger(item.value) || (item.value as number) < 0)
				throw invalidArgument(
					`${label}.maxRetries must be a non-negative integer.`,
				);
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
		assertArrayData(value, label);
		const length = (Object.getOwnPropertyDescriptor(value, "length")?.value ??
			-1) as number;
		for (let i = 0; i < length; i += 1) {
			const pair = Object.getOwnPropertyDescriptor(value, String(i));
			if (
				!pair ||
				!("value" in pair) ||
				!Array.isArray(pair.value) ||
				Object.getPrototypeOf(pair.value) !== Array.prototype
			)
				throw invalidArgument(`${label} must contain string pairs.`);
			assertArrayData(pair.value, `${label} entry`);
			if (
				pair.value.length !== 2 ||
				pair.value.some((item) => typeof item !== "string")
			)
				throw invalidArgument(`${label} must contain string pairs.`);
		}
		if (!isValidTrackerHeaders(value))
			throw invalidArgument(`${label} is invalid.`);
		return;
	}
	assertPlainDataRecord(value, label);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || key === "toJSON")
			throw invalidArgument(`${label} contains an invalid key.`);
		const item = readDataProperty(value, key);
		if (typeof item.value !== "string")
			throw invalidArgument(`${label} values must be strings.`);
	}
	if (!isValidTrackerHeaders(value))
		throw invalidArgument(`${label} is invalid.`);
}

function assertArrayData(value: unknown[], label: string): void {
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (
			typeof key !== "string" ||
			(key !== "length" && !/^\\d+$/.test(key)) ||
			descriptor?.get !== undefined ||
			descriptor?.set !== undefined
		)
			throw invalidArgument(`${label} must contain only data properties.`);
	}
	for (let i = 0; i < value.length; i += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
		if (!descriptor || !("value" in descriptor))
			throw invalidArgument(`${label} must be dense.`);
	}
}

function validateConfig(
	value: unknown,
	label: string,
): asserts value is TrackerConfig {
	assertPlainDataRecord(value, label);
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
		if (typeof key !== "string" || !allowed.has(key))
			throw invalidArgument(`${label} contains unsupported properties.`);
	}
	const baseUrl = readDataProperty(value, "baseUrl");
	const token = readDataProperty(value, "token");
	const authType = readDataProperty(value, "authType");
	const orgId = readDataProperty(value, "orgId");
	const cloudOrgId = readDataProperty(value, "cloudOrgId");
	if (!baseUrl.present || !isSafeBaseUrl(baseUrl.value))
		throw invalidArgument(`${label} base URL is invalid.`);
	if (!token.present || !isSafeConfigString(token.value, false))
		throw invalidArgument(`${label} token is invalid.`);
	if (
		!authType.present ||
		(authType.value !== "oauth" && authType.value !== "iam")
	)
		throw invalidArgument(`${label} auth type is invalid.`);
	if (
		(!orgId.present || orgId.value === undefined) &&
		(!cloudOrgId.present || cloudOrgId.value === undefined)
	)
		throw invalidArgument(`${label} organization ID is required.`);
	for (const [name, item] of [
		["orgId", orgId],
		["cloudOrgId", cloudOrgId],
	] as const) {
		if (
			item.present &&
			item.value !== undefined &&
			!isSafeConfigString(item.value)
		)
			throw invalidArgument(`${label} ${name} is invalid.`);
	}
	for (const name of ["queue"] as const) {
		const item = readDataProperty(value, name);
		if (
			item.present &&
			item.value !== undefined &&
			!isSafeConfigString(item.value)
		)
			throw invalidArgument(`${label} ${name} is invalid.`);
	}
	const board = readDataProperty(value, "boardId");
	if (
		board.present &&
		board.value !== undefined &&
		(!Number.isSafeInteger(board.value) || (board.value as number) < 1)
	)
		throw invalidArgument(`${label} board ID is invalid.`);
	const status = readDataProperty(value, "statusMap");
	if (status.present && status.value !== undefined) {
		assertPlainDataRecord(status.value, `${label}.statusMap`);
		for (const key of Reflect.ownKeys(status.value)) {
			if (typeof key !== "string" || !isSafeConfigString(key))
				throw invalidArgument(`${label} status map is invalid.`);
			const item = readDataProperty(status.value, key);
			if (!item.present || !isSafeConfigString(item.value))
				throw invalidArgument(`${label} status map is invalid.`);
		}
	}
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
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) i += 1;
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
function requireLinks(value: unknown): IssueLink[] {
	assertSafeResponseData(value);
	const parsed = issueLinksResponseSchema.safeParse(value);
	if (!parsed.success) throw invalidResponse();
	return parsed.data;
}
function requireLink(value: unknown): IssueLink {
	assertSafeResponseData(value);
	const parsed = issueLinkSchema.safeParse(value);
	if (!parsed.success) throw invalidResponse();
	return parsed.data;
}
function assertSafeResponseData(
	value: unknown,
	active = new WeakSet<object>(),
): void {
	if (value === null || typeof value === "string" || typeof value === "boolean")
		return;
	if (typeof value === "number") {
		if (Number.isFinite(value)) return;
		throw invalidResponse();
	}
	if (typeof value !== "object") throw invalidResponse();
	if (active.has(value)) throw invalidResponse();
	active.add(value);
	try {
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype)
				throw invalidResponse();
			for (const key of Reflect.ownKeys(value)) {
				const descriptor = Object.getOwnPropertyDescriptor(value, key);
				if (
					typeof key !== "string" ||
					key === "toJSON" ||
					descriptor?.get !== undefined ||
					descriptor?.set !== undefined
				)
					throw invalidResponse();
			}
			for (let i = 0; i < value.length; i += 1) {
				const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
				if (!descriptor || !("value" in descriptor)) throw invalidResponse();
				assertSafeResponseData(descriptor.value, active);
			}
		} else {
			const prototype = Object.getPrototypeOf(value);
			if (prototype !== Object.prototype && prototype !== null)
				throw invalidResponse();
			for (const key of Reflect.ownKeys(value)) {
				const descriptor = Object.getOwnPropertyDescriptor(value, key);
				if (
					typeof key !== "string" ||
					key === "toJSON" ||
					descriptor?.get !== undefined ||
					descriptor?.set !== undefined ||
					!descriptor ||
					!("value" in descriptor)
				)
					throw invalidResponse();
				assertSafeResponseData(descriptor.value, active);
			}
		}
	} finally {
		active.delete(value);
	}
}
function invalidResponse(): CliError {
	return new CliError(
		"Tracker issue link response was invalid.",
		1,
		"API_ERROR",
	);
}
function invalidClient(): CliError {
	return new CliError(
		"Injected issue links client must expose a callable request method and an optional string baseUrl.",
		1,
		"INVALID_ARGUMENT",
	);
}
function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
