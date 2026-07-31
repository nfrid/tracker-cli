import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import { normalizeOpaqueIdentifier } from "../tracker/identifiers.ts";
import {
	isValidTrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	buildAddChecklistItemRequest,
	buildClearChecklistRequest,
	buildDeleteChecklistItemRequest,
	buildEditChecklistItemRequest,
	buildListChecklistItemsRequest,
	normalizeChecklistLimit,
	normalizeChecklistText,
} from "./requests.ts";
import {
	type ChecklistItem,
	type ChecklistMutationResponse,
	checklistItemsResponseSchema,
	checklistMutationResponseSchema,
} from "./schemas.ts";
import type {
	AddChecklistItemOptions,
	ChecklistItemInput,
	ChecklistRequestClient,
	ChecklistRequestControls,
	ChecklistServiceOptions,
	ClearChecklistOptions,
	DeleteChecklistItemOptions,
	EditChecklistItemInput,
	EditChecklistItemOptions,
	ListChecklistItemsOptions,
} from "./types.ts";
import { MAX_CHECKLIST_LIMIT } from "./types.ts";

/** Adapter that keeps checklist operations out of the legacy TrackerClient surface. */
export class TrackerChecklistClient implements ChecklistRequestClient {
	constructor(private readonly config: TrackerConfig) {
		assertSafeConfig(config, "Checklist client config");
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

export function createChecklistClient(
	config: TrackerConfig,
): TrackerChecklistClient {
	return new TrackerChecklistClient(config);
}

export async function listChecklistItems(
	issue: string,
	options: ListChecklistItemsOptions = {},
): Promise<ChecklistItem[]> {
	assertServiceOptions(options, "List checklist options", ["limit"]);
	const limitValue = ownData(options, "limit");
	const limit = normalizeChecklistLimit(
		limitValue.present ? limitValue.value : undefined,
	);
	const built = buildListChecklistItemsRequest(issue);
	const client = resolveClient(options);
	const result = await requestSafely<ChecklistItem[]>(client, built.path, {
		...requestControls(options),
		method: built.method,
		version: "v3",
		maxRetries: normalizeReadRetries(options),
		schema: checklistItemsResponseSchema,
	});
	return validateItems(result).slice(0, limit);
}

export async function addChecklistItem(
	issue: string,
	input: ChecklistItemInput,
	options: AddChecklistItemOptions = {},
): Promise<ChecklistMutationResponse> {
	assertServiceOptions(options, "Add checklist options");
	const built = buildAddChecklistItemRequest(issue, input);
	const result = await requestSafely<ChecklistMutationResponse>(
		resolveClient(options),
		built.path,
		{
			...requestControls(options),
			method: built.method,
			version: "v3",
			body: built.body,
			maxRetries: 0,
			schema: checklistMutationResponseSchema,
		},
	);
	return requireMutation(result);
}

export async function editChecklistItem(
	issue: string,
	itemId: string,
	changes: EditChecklistItemInput,
	options: EditChecklistItemOptions = {},
): Promise<ChecklistMutationResponse> {
	assertServiceOptions(options, "Edit checklist options");
	const client = resolveClient(options);
	const snapshotRequest = buildListChecklistItemsRequest(issue);
	const snapshotResponse = await requestSafely<ChecklistItem[]>(
		client,
		snapshotRequest.path,
		{
			...requestControls(options),
			method: snapshotRequest.method,
			version: "v3",
			maxRetries: normalizeReadRetries(options),
			schema: checklistItemsResponseSchema,
		},
	);
	const snapshot = validateItems(snapshotResponse, true);
	const built = buildEditChecklistItemRequest(issue, itemId, snapshot, changes);
	const result = await requestSafely<ChecklistMutationResponse>(
		client,
		built.path,
		{
			...requestControls(options),
			method: built.method,
			version: "v3",
			body: built.body,
			maxRetries: 0,
			schema: checklistMutationResponseSchema,
		},
	);
	return requireMutation(result);
}

export async function deleteChecklistItem(
	issue: string,
	itemId: string,
	options: DeleteChecklistItemOptions = {},
): Promise<ChecklistMutationResponse> {
	assertServiceOptions(options, "Delete checklist item options");
	const built = buildDeleteChecklistItemRequest(issue, itemId);
	const result = await requestSafely<ChecklistMutationResponse>(
		resolveClient(options),
		built.path,
		{
			...requestControls(options),
			method: built.method,
			version: "v3",
			maxRetries: 0,
			schema: checklistMutationResponseSchema,
		},
	);
	return requireMutation(result);
}

export async function clearChecklist(
	issue: string,
	options: ClearChecklistOptions = {},
): Promise<ChecklistMutationResponse> {
	assertServiceOptions(options, "Clear checklist options");
	const built = buildClearChecklistRequest(issue);
	const result = await requestSafely<ChecklistMutationResponse>(
		resolveClient(options),
		built.path,
		{
			...requestControls(options),
			method: built.method,
			version: "v3",
			maxRetries: 0,
			schema: checklistMutationResponseSchema,
		},
	);
	return requireMutation(result);
}

async function requestSafely<T>(
	client: ChecklistRequestClient,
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
		throw error;
	}
}

function normalizeReadRetries(options: ChecklistServiceOptions): number {
	const direct = ownData(options, "maxRetries");
	const request = ownData(options, "request");
	const controls = ownData(options, "controls");
	const nestedRequest =
		request.present && request.value !== undefined
			? ownData(request.value as object, "maxRetries")
			: { present: false };
	const nestedControls =
		controls.present && controls.value !== undefined
			? ownData(controls.value as object, "maxRetries")
			: { present: false };
	const value =
		direct.present && direct.value !== undefined
			? direct.value
			: nestedControls.present && nestedControls.value !== undefined
				? nestedControls.value
				: nestedRequest.value;
	return value === undefined ? 2 : Math.min(2, value as number);
}

function validateItems(value: unknown, strictItems = false): ChecklistItem[] {
	if (value === undefined || value instanceof Response) throw invalidResponse();
	const safe = cloneChecklistSnapshot(value);
	let parsed: ChecklistItem[];
	try {
		parsed = checklistItemsResponseSchema.parse(safe);
	} catch {
		throw invalidResponse();
	}
	const ids = new Set<string>();
	for (const item of parsed) {
		if (strictItems) {
			try {
				normalizeOpaqueIdentifier(item.id);
				normalizeChecklistText(item.text);
			} catch {
				throw invalidResponse();
			}
		}
		if (ids.has(item.id))
			throw new CliError("Checklist item IDs must be unique.", 1, "API_ERROR");
		ids.add(item.id);
	}
	return parsed;
}

function requireMutation(value: unknown): ChecklistMutationResponse {
	if (value === undefined || value instanceof Response) throw invalidResponse();
	const safe = cloneChecklistResponse(value);
	try {
		return checklistMutationResponseSchema.parse(
			safe,
		) as ChecklistMutationResponse;
	} catch {
		throw invalidResponse();
	}
}

/** Validate and clone arbitrary injected response data before any schema traversal. */
function cloneChecklistResponse(value: unknown): Record<string, unknown> {
	if (!isPlainRecord(value)) throw invalidResponse();
	return cloneSafeJson(value, new WeakSet<object>()) as Record<string, unknown>;
}

export function cloneChecklistSnapshot(value: unknown): ChecklistItem[] {
	if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
		throw invalidResponse();
	if (value.length > MAX_CHECKLIST_LIMIT)
		throw new CliError(
			"Tracker checklist response exceeded the 1000-item limit.",
			1,
			"API_ERROR",
		);
	const cloned = cloneSafeJson(value, new WeakSet<object>());
	if (!Array.isArray(cloned)) throw invalidResponse();
	return cloned as ChecklistItem[];
}

function cloneSafeJson(value: unknown, active: WeakSet<object>): unknown {
	if (value === null || typeof value === "boolean") return value;
	if (typeof value === "string") {
		if (!isSafeString(value)) throw invalidResponse();
		return value;
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw invalidResponse();
		return value;
	}
	if (typeof value !== "object") throw invalidResponse();
	if (active.has(value)) throw invalidResponse();
	active.add(value);
	try {
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype)
				throw invalidResponse();
			const result: unknown[] = [];
			for (let index = 0; index < value.length; index += 1) {
				const descriptor = Object.getOwnPropertyDescriptor(
					value,
					String(index),
				);
				if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
					throw invalidResponse();
				result.push(cloneSafeJson(descriptor.value, active));
			}
			for (const key of Reflect.ownKeys(value)) {
				if (
					typeof key !== "string" ||
					(key !== "length" &&
						(!/^\d+$/.test(key) ||
							String(Number(key)) !== key ||
							Number(key) >= value.length))
				)
					throw invalidResponse();
			}
			return result;
		}
		if (!isPlainRecord(value)) throw invalidResponse();
		const result = Object.create(null) as Record<string, unknown>;
		for (const key of Reflect.ownKeys(value)) {
			if (typeof key !== "string" || key === "toJSON") throw invalidResponse();
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
				throw invalidResponse();
			result[key] = cloneSafeJson(descriptor.value, active);
		}
		return result;
	} finally {
		active.delete(value);
	}
}

function isSafeString(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
	}
	return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function resolveClient(
	options: ChecklistServiceOptions,
): ChecklistRequestClient {
	const injected = ownData(options, "client");
	if (injected.present && injected.value !== undefined)
		return normalizeInjectedClient(injected.value);
	const config = ownData(options, "config");
	return createChecklistClient(
		(config.present && config.value !== undefined
			? config.value
			: getTrackerConfig()) as TrackerConfig,
	);
}

function normalizeInjectedClient(value: unknown): ChecklistRequestClient {
	if (
		value === null ||
		(typeof value !== "object" && typeof value !== "function")
	)
		throw invalidClient();
	const method = findClientDataProperty(value, "request");
	if (method === undefined || typeof method !== "function")
		throw invalidClient();
	const bound = Function.prototype.bind.call(
		method,
		value,
	) as ChecklistRequestClient["request"];
	return { request: bound };
}

function findClientDataProperty(value: object, key: string): unknown {
	let current: object | null = value;
	while (current !== null && current !== Object.prototype) {
		const descriptor = Object.getOwnPropertyDescriptor(current, key);
		if (descriptor !== undefined) {
			if (!Object.hasOwn(descriptor, "value")) throw invalidClient();
			return descriptor.value;
		}
		current = Object.getPrototypeOf(current) as object | null;
	}
	return undefined;
}

function requestControls(
	options: ChecklistServiceOptions,
): ChecklistRequestControls {
	const direct = ownData(options, "request");
	const grouped = ownData(options, "controls");
	const result: ChecklistRequestControls = {
		...(isControls(direct.value) ? direct.value : {}),
		...(isControls(grouped.value) ? grouped.value : {}),
	};
	for (const key of [
		"headers",
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
	] as const) {
		const item = ownData(options, key);
		if (item.present) result[key] = item.value as never;
	}
	return result;
}
function isControls(value: unknown): value is ChecklistRequestControls {
	if (value === undefined) return false;
	if (!isPlainRecord(value))
		throw new CliError(
			"Checklist request controls must be a plain object.",
			1,
			"INVALID_ARGUMENT",
		);
	for (const key of Reflect.ownKeys(value)) {
		if (
			typeof key !== "string" ||
			![
				"headers",
				"timeoutMs",
				"signal",
				"maxRetries",
				"maxRetryDelayMs",
			].includes(key)
		)
			throw new CliError(
				"Unknown checklist request control.",
				1,
				"INVALID_ARGUMENT",
			);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			throw new CliError(
				"Checklist request controls must use data properties.",
				1,
				"INVALID_ARGUMENT",
			);
		assertControlValue(key, descriptor.value, "Checklist request");
	}
	return true;
}

function assertServiceOptions(
	value: unknown,
	label: string,
	extraKeys: readonly string[] = [],
): asserts value is ChecklistServiceOptions {
	if (!isPlainRecord(value))
		throw new CliError(
			`${label} must be a plain object.`,
			1,
			"INVALID_ARGUMENT",
		);
	const allowed = new Set([
		"config",
		"client",
		"request",
		"controls",
		"headers",
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
		...extraKeys,
	]);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || !allowed.has(key))
			throw new CliError(`Unknown ${label} key.`, 1, "INVALID_ARGUMENT");
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			throw new CliError(
				`${label} must use data properties.`,
				1,
				"INVALID_ARGUMENT",
			);
	}
	for (const name of ["request", "controls"] as const) {
		const nested = ownData(value, name);
		if (nested.present) isControls(nested.value);
	}
	const headers = ownData(value, "headers");
	if (headers.present) assertSafeHeaders(headers.value, `${label}.headers`);
	for (const key of [
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
	] as const) {
		const item = ownData(value, key);
		if (item.present) assertControlValue(key, item.value, label);
	}
	const config = ownData(value, "config");
	if (config.present && config.value !== undefined)
		assertSafeConfig(config.value, `${label}.config`);
}

function assertControlValue(key: string, value: unknown, label: string): void {
	if (key === "headers") assertSafeHeaders(value, `${label}.headers`);
	else if (key === "signal") assertSafeSignal(value, `${label}.signal`);
	else if (
		key === "timeoutMs" &&
		value !== undefined &&
		(typeof value !== "number" || !Number.isFinite(value) || value < 0)
	)
		throw new CliError(
			`${label}.timeoutMs must be a non-negative number.`,
			1,
			"INVALID_ARGUMENT",
		);
	else if (
		(key === "maxRetries" || key === "maxRetryDelayMs") &&
		value !== undefined &&
		(!Number.isSafeInteger(value) || (value as number) < 0)
	)
		throw new CliError(
			`${label}.${key} must be a non-negative integer.`,
			1,
			"INVALID_ARGUMENT",
		);
}

function assertSafeSignal(value: unknown, label: string): void {
	if (
		value !== undefined &&
		!(typeof AbortSignal !== "undefined" && value instanceof AbortSignal)
	)
		throw new CliError(
			`${label} must be an AbortSignal.`,
			1,
			"INVALID_ARGUMENT",
		);
}
function assertSafeHeaders(value: unknown, label: string): void {
	if (value === undefined) return;
	if (value instanceof Headers) {
		if (!isValidTrackerHeaders(value))
			throw new CliError(
				`${label} must contain valid Tracker headers.`,
				1,
				"INVALID_ARGUMENT",
			);
		try {
			for (const [name, headerValue] of value) {
				if (
					["authorization", "x-org-id", "x-cloud-org-id"].includes(
						name.toLowerCase(),
					) ||
					!isSafeHeaderString(name) ||
					!isSafeHeaderString(headerValue)
				)
					throw new Error();
			}
		} catch {
			throw new CliError(
				`${label} must not contain authentication headers.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
		return;
	}
	if (Array.isArray(value)) {
		if (Object.getPrototypeOf(value) !== Array.prototype)
			throw new CliError(
				`${label} must contain valid Tracker headers.`,
				1,
				"INVALID_ARGUMENT",
			);
		for (const key of Reflect.ownKeys(value)) {
			if (
				typeof key !== "string" ||
				(key !== "length" &&
					(!/^\d+$/.test(key) ||
						String(Number(key)) !== key ||
						Number(key) >= value.length))
			)
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
		}
		const outerLength = Object.getOwnPropertyDescriptor(value, "length");
		if (
			outerLength === undefined ||
			!Object.hasOwn(outerLength, "value") ||
			outerLength.value !== value.length
		)
			throw new CliError(
				`${label} must contain valid Tracker headers.`,
				1,
				"INVALID_ARGUMENT",
			);
		for (let index = 0; index < outerLength.value; index += 1) {
			const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
			if (
				descriptor === undefined ||
				!Object.hasOwn(descriptor, "value") ||
				!Array.isArray(descriptor.value) ||
				Object.getPrototypeOf(descriptor.value) !== Array.prototype
			)
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
			const pair = descriptor.value;
			const pairLength = Object.getOwnPropertyDescriptor(pair, "length");
			if (
				pairLength === undefined ||
				!Object.hasOwn(pairLength, "value") ||
				pairLength.value !== 2
			)
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
			for (const pairKey of Reflect.ownKeys(pair)) {
				if (
					typeof pairKey !== "string" ||
					(pairKey !== "length" && pairKey !== "0" && pairKey !== "1")
				)
					throw new CliError(
						`${label} must contain valid Tracker headers.`,
						1,
						"INVALID_ARGUMENT",
					);
				const pairDescriptor = Object.getOwnPropertyDescriptor(pair, pairKey);
				if (
					pairDescriptor === undefined ||
					!Object.hasOwn(pairDescriptor, "value")
				)
					throw new CliError(
						`${label} must contain valid Tracker headers.`,
						1,
						"INVALID_ARGUMENT",
					);
			}
			const first = Object.getOwnPropertyDescriptor(pair, "0");
			const second = Object.getOwnPropertyDescriptor(pair, "1");
			if (
				first === undefined ||
				second === undefined ||
				!isSafeHeaderString(first.value) ||
				!isSafeHeaderString(second.value)
			)
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
		}
	} else if (!isPlainRecord(value)) {
		throw new CliError(
			`${label} must contain valid Tracker headers.`,
			1,
			"INVALID_ARGUMENT",
		);
	} else {
		for (const key of Reflect.ownKeys(value)) {
			if (typeof key !== "string")
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (
				descriptor === undefined ||
				!Object.hasOwn(descriptor, "value") ||
				!isSafeHeaderString(descriptor.value)
			)
				throw new CliError(
					`${label} must contain valid Tracker headers.`,
					1,
					"INVALID_ARGUMENT",
				);
		}
	}
	if (!isValidTrackerHeaders(value as never))
		throw new CliError(
			`${label} must contain valid Tracker headers.`,
			1,
			"INVALID_ARGUMENT",
		);
	try {
		for (const [name, headerValue] of new Headers(value as never)) {
			if (
				["authorization", "x-org-id", "x-cloud-org-id"].includes(
					name.toLowerCase(),
				) ||
				!isSafeHeaderString(name) ||
				!isSafeHeaderString(headerValue)
			)
				throw new Error();
		}
	} catch {
		throw new CliError(
			`${label} must not contain authentication headers.`,
			1,
			"INVALID_ARGUMENT",
		);
	}
}

function isSafeHeaderString(value: unknown): value is string {
	if (typeof value !== "string") return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
	}
	return true;
}

function assertSafeConfig(
	value: unknown,
	label: string,
): asserts value is TrackerConfig {
	if (!isPlainRecord(value)) throw invalidConfig(label);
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
			throw invalidConfig(label);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			throw invalidConfig(label);
	}
	const baseUrl = requireConfigString(value, "baseUrl", label, false);
	const token = requireConfigString(value, "token", label, true);
	if (baseUrl.trim() !== baseUrl || token.trim() === "")
		throw invalidConfig(label);
	try {
		const parsed = new URL(baseUrl);
		if (
			(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
			parsed.username ||
			parsed.password
		)
			throw new Error();
	} catch {
		throw invalidConfig(label);
	}
	const authType = requireConfigString(value, "authType", label, false);
	if (authType !== "oauth" && authType !== "iam") throw invalidConfig(label);
	const orgId = optionalConfigString(value, "orgId", label);
	const cloudOrgId = optionalConfigString(value, "cloudOrgId", label);
	if (!orgId && !cloudOrgId) throw invalidConfig(label);
	const queue = optionalConfigString(value, "queue", label);
	void queue;
	const board = ownData(value, "boardId");
	if (board.present && board.value !== undefined) {
		if (
			typeof board.value !== "number" ||
			!Number.isSafeInteger(board.value) ||
			board.value <= 0
		)
			throw invalidConfig(label);
	}
	const status = ownData(value, "statusMap");
	if (status.present && status.value !== undefined)
		assertSafeStatusMap(status.value, label);
}

function requireConfigString(
	value: Record<string, unknown>,
	key: string,
	label: string,
	nonEmpty: boolean,
): string {
	const item = ownData(value, key);
	if (
		!item.present ||
		typeof item.value !== "string" ||
		!isSafeConfigString(item.value) ||
		(nonEmpty && item.value.length === 0)
	)
		throw invalidConfig(label);
	return item.value;
}
function optionalConfigString(
	value: Record<string, unknown>,
	key: string,
	label: string,
): string | undefined {
	const item = ownData(value, key);
	if (!item.present || item.value === undefined) return undefined;
	if (
		typeof item.value !== "string" ||
		item.value.trim() === "" ||
		!isSafeConfigString(item.value)
	)
		throw invalidConfig(label);
	return item.value;
}
function assertSafeStatusMap(value: unknown, label: string): void {
	if (!isPlainRecord(value)) throw invalidConfig(label);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || key === "" || !isSafeConfigString(key))
			throw invalidConfig(label);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (
			descriptor === undefined ||
			!Object.hasOwn(descriptor, "value") ||
			typeof descriptor.value !== "string" ||
			!isSafeConfigString(descriptor.value)
		)
			throw invalidConfig(label);
	}
}
function isSafeConfigString(value: string): boolean {
	if (value.length === 0) return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
	}
	return true;
}
function invalidConfig(label: string): CliError {
	return new CliError(`${label} is invalid.`, 1, "INVALID_ARGUMENT");
}

function ownData(
	value: object,
	key: string,
): { present: boolean; value?: unknown } {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (descriptor === undefined) return { present: false };
	if (!Object.hasOwn(descriptor, "value"))
		throw new CliError(
			`Checklist option ${key} must be a data property.`,
			1,
			"INVALID_ARGUMENT",
		);
	return { present: true, value: descriptor.value };
}
function invalidClient(): CliError {
	return new CliError(
		"Injected checklist client must expose a callable request method.",
		1,
		"INVALID_ARGUMENT",
	);
}
function invalidResponse(): CliError {
	return new CliError(
		"Tracker checklist response was invalid.",
		1,
		"API_ERROR",
	);
}
