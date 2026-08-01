import type { z } from "zod";
import type { TrackerConfig } from "../config.ts";

export type TrackerErrorCode =
	| "HTTP_ERROR"
	| "INVALID_RESPONSE"
	| "NETWORK_ERROR"
	| "PARSE_ERROR"
	| "TIMEOUT"
	| "ABORTED";

export class TrackerApiError extends Error {
	override readonly name = "TrackerApiError";
	readonly code: TrackerErrorCode;

	constructor(
		message: string,
		readonly status: number,
		readonly responseBody = "",
		options: { code?: TrackerErrorCode } = {},
	) {
		super(message);
		this.code = options.code ?? "HTTP_ERROR";
	}
}

export type TrackerHeaders =
	| Headers
	| Record<string, string>
	| Array<[string, string]>;
export type TrackerQueryValue = string | number | boolean | null | undefined;
export type TrackerQuery =
	| URLSearchParams
	| Record<string, TrackerQueryValue | TrackerQueryValue[]>;

/** Runtime guard matching the public TrackerHeaders type without coercion. */
export function isValidTrackerHeaders(value: unknown): value is TrackerHeaders {
	try {
		if (value instanceof Headers) return true;
		const entries: Array<[string, string]> = [];
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype) return false;
			const length = dataProperty(value, "length");
			if (
				typeof length !== "number" ||
				!Number.isSafeInteger(length) ||
				length < 0
			)
				return false;
			for (const key of Reflect.ownKeys(value)) {
				if (!isDenseIndexKey(key, length)) return false;
				const descriptor = Object.getOwnPropertyDescriptor(value, key);
				if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
					return false;
			}
			for (let index = 0; index < length; index += 1) {
				const pair = dataProperty(value, String(index));
				if (!isHeaderTuple(pair)) return false;
				const name = dataProperty(pair, "0");
				const item = dataProperty(pair, "1");
				if (
					typeof name !== "string" ||
					typeof item !== "string" ||
					hasHeaderLineBreak(name) ||
					hasHeaderLineBreak(item)
				)
					return false;
				entries.push([name, item]);
			}
		} else {
			if (!isPlainHeadersRecord(value)) return false;
			for (const key of Reflect.ownKeys(value)) {
				if (typeof key !== "string") return false;
				const item = dataProperty(value, key);
				if (
					typeof item !== "string" ||
					hasHeaderLineBreak(key) ||
					hasHeaderLineBreak(item)
				)
					return false;
				entries.push([key, item]);
			}
		}
		// Validate names and values through the native Headers implementation,
		// but only after copying descriptor values from the caller's container.
		const headers = new Headers();
		for (const [name, item] of entries) headers.append(name, item);
		return true;
	} catch {
		return false;
	}
}

function dataProperty(value: object, key: PropertyKey): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	return descriptor !== undefined && Object.hasOwn(descriptor, "value")
		? descriptor.value
		: undefined;
}

function isHeaderTuple(value: unknown): value is [unknown, unknown] {
	if (value === null || typeof value !== "object") return false;
	if (Array.isArray(value) && Object.getPrototypeOf(value) !== Array.prototype)
		return false;
	if (!Array.isArray(value)) return false;
	const length = dataProperty(value, "length");
	if (length !== 2) return false;
	for (const key of Reflect.ownKeys(value)) {
		if (key !== "length" && key !== "0" && key !== "1") return false;
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			return false;
	}
	return true;
}

function isDenseIndexKey(key: PropertyKey, length: number): boolean {
	if (key === "length") return true;
	return (
		typeof key === "string" &&
		/^\d+$/.test(key) &&
		String(Number(key)) === key &&
		Number(key) < length
	);
}

export type TrackerApiVersion = "v2" | "v3";
export type TrackerUrlVersion =
	| TrackerApiVersion
	| { version?: TrackerApiVersion };
export type TrackerRawBody = NonNullable<RequestInit["body"]>;

export type TrackerRequestOptions<T = unknown> = {
	method?: string;
	query?: TrackerQuery;
	/** A legacy JSON body, or an implicitly recognized FormData/Blob body. */
	body?: unknown;
	/** Explicit JSON body for callers that also need to use a raw body option. */
	jsonBody?: unknown;
	/** Explicit raw fetch body. Raw bodies are never retried. */
	rawBody?: TrackerRawBody;
	headers?: TrackerHeaders;
	schema?: z.ZodType<T>;
	/** Select the documented API path version without changing config.baseUrl. */
	version?: TrackerApiVersion;
	timeoutMs?: number;
	signal?: AbortSignal;
	/** Maximum number of retries after the first safe read request. */
	maxRetries?: number;
	/** Maximum time spent waiting for one Retry-After value. */
	maxRetryDelayMs?: number;
	/** Allow bounded retries for a POST endpoint that is semantically read-only. */
	retrySafeRead?: boolean;
	/** Permit an empty successful response when a schema is supplied. */
	allowEmpty?: boolean;
	/** Observe the final successful response before its body is parsed. */
	onResponse?: (response: Response) => void;
};

type RequestWithSchema<T> = Omit<
	TrackerRequestOptions<T>,
	"schema" | "allowEmpty"
> & {
	schema: z.ZodType<T>;
	allowEmpty?: false;
};

type RequestWithOptionalSchema<T> = Omit<
	TrackerRequestOptions<T>,
	"schema" | "allowEmpty"
> & {
	schema: z.ZodType<T>;
	allowEmpty: true;
};

type RequestWithoutSchema = Omit<
	TrackerRequestOptions<unknown>,
	"schema" | "allowEmpty"
> & {
	schema?: undefined;
	allowEmpty?: undefined;
};

export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_MAX_RETRY_DELAY_MS = 1_000;

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export function buildTrackerUrl(
	config: TrackerConfig,
	path: string,
	query: TrackerQuery = {},
	version?: TrackerUrlVersion,
): URL {
	const isAbsolutePath =
		path.startsWith("http://") || path.startsWith("https://");
	const requestedVersion =
		typeof version === "object" ? version.version : version;
	const url = isAbsolutePath
		? new URL(path)
		: (() => {
				const baseUrl = new URL(config.baseUrl);
				const selectedBasePath = selectVersionedBasePath(
					baseUrl.pathname,
					requestedVersion,
				);
				const pathSuffix =
					path === "" ? "" : path.startsWith("/") ? path : `/${path}`;
				const joinedPath = `${
					selectedBasePath === "/" ? "" : selectedBasePath
				}${pathSuffix}`;
				return new URL(`${baseUrl.origin}${joinedPath}`);
			})();

	if (query instanceof URLSearchParams) {
		for (const [key, value] of query) {
			url.searchParams.append(key, value);
		}
		return url;
	}

	for (const [key, value] of Object.entries(query)) {
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item !== null && item !== undefined) {
					url.searchParams.append(key, String(item));
				}
			}
			continue;
		}

		if (value !== null && value !== undefined) {
			url.searchParams.set(key, String(value));
		}
	}

	return url;
}

function selectVersionedBasePath(
	pathname: string,
	version: TrackerApiVersion | undefined,
): string {
	const basePath =
		pathname.endsWith("/") && pathname !== "/"
			? pathname.slice(0, -1)
			: pathname;

	if (version === undefined) {
		return basePath;
	}

	const trailingVersion = /\/v\d+$/i;
	if (trailingVersion.test(basePath)) {
		return basePath.replace(trailingVersion, `/${version}`);
	}

	return `${basePath === "/" ? "" : basePath}/${version}`;
}

export function request<T>(
	config: TrackerConfig,
	path: string,
	options: RequestWithOptionalSchema<T>,
): Promise<T | undefined>;
export function request<T>(
	config: TrackerConfig,
	path: string,
	options: RequestWithSchema<T>,
): Promise<T>;
export function request(
	config: TrackerConfig,
	path: string,
	options?: RequestWithoutSchema,
): Promise<Response>;
export function request(
	config: TrackerConfig,
	path: string,
	options: TrackerRequestOptions,
): Promise<unknown | undefined | Response>;
export async function request<T>(
	config: TrackerConfig,
	path: string,
	options: TrackerRequestOptions<unknown> = {},
): Promise<T | undefined | Response> {
	const method = (options.method ?? "GET").toUpperCase();
	const url = buildTrackerUrl(config, path, options.query, options.version);
	const headers = createHeaders(config, url, options.headers);
	const preparedBody = createBody(
		options.body,
		options.jsonBody,
		options.rawBody,
		headers,
	);
	const body = preparedBody.body;
	const controller = new AbortController();
	const maxRetries = normalizeNonNegativeInteger(
		options.maxRetries,
		DEFAULT_MAX_RETRIES,
	);
	const maxRetryDelayMs = normalizeNonNegativeInteger(
		options.maxRetryDelayMs,
		DEFAULT_MAX_RETRY_DELAY_MS,
	);
	const timeoutMs = normalizeTimeout(options.timeoutMs);
	let timedOut = false;
	let externallyAborted = false;
	let timeoutId: ReturnType<typeof setTimeout> | undefined;

	if (options.signal?.aborted) {
		throw createAbortError();
	}

	const abortFromExternalSignal = (): void => {
		externallyAborted = true;
		controller.abort();
	};

	if (options.signal) {
		options.signal.addEventListener("abort", abortFromExternalSignal, {
			once: true,
		});
	}

	if (timeoutMs !== undefined) {
		timeoutId = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);
	}

	try {
		for (let attempt = 0; ; attempt += 1) {
			let response: Response;

			try {
				response = await fetchWithSignal(
					url,
					{
						method,
						headers,
						body,
						signal: controller.signal,
					},
					controller.signal,
				);
			} catch {
				if (timedOut) {
					throw createTimeoutError(timeoutMs);
				}

				if (externallyAborted || controller.signal.aborted) {
					throw createAbortError();
				}

				throw new TrackerApiError(
					"Yandex Tracker API request could not be completed",
					0,
					"",
					{ code: "NETWORK_ERROR" },
				);
			}

			if (!response.ok) {
				const retryDelay = getRetryDelay(
					response,
					method,
					attempt,
					maxRetries,
					maxRetryDelayMs,
					options.retrySafeRead === true,
					preparedBody.isRaw,
				);

				if (retryDelay !== undefined) {
					cancelResponseBody(response);
					await sleep(retryDelay, controller.signal);
					continue;
				}

				throw await raceWithSignal(
					() => createHttpError(response, config.token),
					controller.signal,
				);
			}

			options.onResponse?.(response);

			if (options.schema === undefined) {
				return response;
			}

			const schema = options.schema;
			const parsed = await raceWithSignal(
				() => parseResponse(response, schema, config.token),
				controller.signal,
			);

			if (parsed === undefined && options.allowEmpty !== true) {
				throw createEmptyResponseError(response);
			}

			return parsed as T | undefined;
		}
	} catch (error) {
		if (error instanceof TrackerApiError) {
			throw error;
		}

		if (timedOut) {
			throw createTimeoutError(timeoutMs);
		}

		if (externallyAborted || controller.signal.aborted) {
			throw createAbortError();
		}

		throw new TrackerApiError(
			"Yandex Tracker API request could not be completed",
			0,
			"",
			{ code: "NETWORK_ERROR" },
		);
	} finally {
		if (timeoutId !== undefined) {
			clearTimeout(timeoutId);
		}
		options.signal?.removeEventListener("abort", abortFromExternalSignal);
	}
}

function hasHeaderLineBreak(value: string): boolean {
	return value.includes("\r") || value.includes("\n");
}

function isPlainHeadersRecord(value: unknown): value is Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function createHeaders(
	config: TrackerConfig,
	url: URL,
	extraHeaders: TrackerHeaders | undefined,
): Headers {
	const headers = new Headers({
		Accept: "application/json",
	});

	if (isTrackerOrigin(config, url)) {
		headers.set(
			"Authorization",
			`${config.authType === "oauth" ? "OAuth" : "Bearer"} ${config.token}`,
		);

		if (config.cloudOrgId) {
			headers.set("X-Cloud-Org-ID", config.cloudOrgId);
		} else if (config.orgId) {
			headers.set("X-Org-ID", config.orgId);
		}
	}
	if (extraHeaders) {
		for (const [key, value] of new Headers(extraHeaders)) {
			headers.set(key, value);
		}
	}

	return headers;
}

function isTrackerOrigin(config: TrackerConfig, url: URL): boolean {
	return new URL(config.baseUrl).origin === url.origin;
}

type PreparedBody = {
	body: TrackerRawBody | undefined;
	isRaw: boolean;
};

function createBody(
	body: unknown,
	jsonBody: unknown,
	rawBody: TrackerRawBody | undefined,
	headers: Headers,
): PreparedBody {
	const hasBody = body !== undefined;
	const hasJsonBody = jsonBody !== undefined;
	const hasRawBody = rawBody !== undefined;
	const bodyIsImplicitlyRaw = hasBody && isImplicitRawBody(body);

	if (
		(hasRawBody && (hasBody || hasJsonBody)) ||
		(hasJsonBody && (hasBody || hasRawBody)) ||
		(bodyIsImplicitlyRaw && hasJsonBody)
	) {
		throw new TrackerApiError(
			"Yandex Tracker API request cannot combine JSON and raw bodies",
			0,
			"",
			{ code: "INVALID_RESPONSE" },
		);
	}

	if (hasRawBody) {
		return { body: rawBody, isRaw: true };
	}

	if (bodyIsImplicitlyRaw) {
		return { body: body as TrackerRawBody, isRaw: true };
	}

	if (!hasBody && !hasJsonBody) {
		return { body: undefined, isRaw: false };
	}

	const jsonValue = hasJsonBody ? jsonBody : body;
	if (!headers.has("content-type")) {
		headers.set("content-type", "application/json");
	}

	try {
		return { body: JSON.stringify(jsonValue), isRaw: false };
	} catch {
		throw new TrackerApiError(
			"Yandex Tracker API request body could not be serialized",
			0,
			"",
			{ code: "INVALID_RESPONSE" },
		);
	}
}

function isImplicitRawBody(value: unknown): value is TrackerRawBody {
	if (
		typeof value === "string" ||
		value === null ||
		typeof value !== "object"
	) {
		return false;
	}

	return (
		(typeof FormData !== "undefined" && value instanceof FormData) ||
		(typeof Blob !== "undefined" && value instanceof Blob) ||
		(typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer) ||
		(typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(value)) ||
		(typeof URLSearchParams !== "undefined" &&
			value instanceof URLSearchParams) ||
		(typeof ReadableStream !== "undefined" && value instanceof ReadableStream)
	);
}

function raceWithSignal<T>(
	operation: () => Promise<T>,
	signal: AbortSignal,
): Promise<T> {
	if (signal.aborted) {
		return Promise.reject(new RequestCancelledError());
	}

	return new Promise<T>((resolve, reject) => {
		let settled = false;

		const onAbort = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			reject(new RequestCancelledError());
		};

		const cleanup = (): void => {
			signal.removeEventListener("abort", onAbort);
		};

		signal.addEventListener("abort", onAbort, { once: true });
		Promise.resolve()
			.then(operation)
			.then(
				(value) => {
					if (settled) {
						return;
					}
					settled = true;
					cleanup();
					resolve(value);
				},
				(error: unknown) => {
					if (settled) {
						return;
					}
					settled = true;
					cleanup();
					reject(error);
				},
			);
	});
}

async function fetchWithSignal(
	input: URL,
	init: RequestInit,
	signal: AbortSignal,
): Promise<Response> {
	if (signal.aborted) {
		throw new RequestCancelledError();
	}

	return new Promise<Response>((resolve, reject) => {
		let settled = false;

		const onAbort = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			reject(new RequestCancelledError());
		};

		const cleanup = (): void => {
			signal.removeEventListener("abort", onAbort);
		};

		signal.addEventListener("abort", onAbort, { once: true });
		Promise.resolve()
			.then(() => fetch(input, { ...init, signal }))
			.then(
				(response) => {
					if (settled) {
						return;
					}
					settled = true;
					cleanup();
					resolve(response);
				},
				(error: unknown) => {
					if (settled) {
						return;
					}
					settled = true;
					cleanup();
					reject(error);
				},
			);
	});
}

async function createHttpError(
	response: Response,
	token: string,
): Promise<TrackerApiError> {
	let body = "";

	try {
		body = await response.text();
	} catch {
		return new TrackerApiError(
			`Yandex Tracker API request failed with ${response.status} ${redact(response.statusText, token)}`,
			response.status,
			"",
			{ code: "HTTP_ERROR" },
		);
	}

	return new TrackerApiError(
		`Yandex Tracker API request failed with ${response.status} ${redact(response.statusText, token)}`,
		response.status,
		redact(body, token),
		{ code: "HTTP_ERROR" },
	);
}

export async function parseResponse<T>(
	response: Response,
	schema: z.ZodType<T>,
	token: string,
): Promise<T | undefined> {
	let body: string;

	try {
		body = await response.text();
	} catch {
		throw new TrackerApiError(
			"Yandex Tracker API response could not be read",
			response.status,
			"",
			{ code: "PARSE_ERROR" },
		);
	}

	if (body.trim() === "") {
		return undefined;
	}

	let value: unknown;

	try {
		value = JSON.parse(body);
	} catch {
		throw new TrackerApiError(
			"Yandex Tracker API returned malformed JSON",
			response.status,
			redact(body, token),
			{ code: "PARSE_ERROR" },
		);
	}

	try {
		return schema.parse(value);
	} catch {
		throw new TrackerApiError(
			"Yandex Tracker API returned an invalid response",
			response.status,
			redact(body, token),
			{ code: "INVALID_RESPONSE" },
		);
	}
}

function getRetryDelay(
	response: Response,
	method: string,
	attempt: number,
	maxRetries: number,
	maxRetryDelayMs: number,
	retrySafeRead: boolean,
	hasRawBody: boolean,
): number | undefined {
	if (
		hasRawBody ||
		(method !== "GET" && !(method === "POST" && retrySafeRead)) ||
		!RETRYABLE_STATUSES.has(response.status) ||
		attempt >= maxRetries
	) {
		return undefined;
	}

	const retryAfter = response.headers.get("retry-after");

	if (retryAfter === null) {
		return undefined;
	}

	const seconds = Number(retryAfter);
	const milliseconds = Number.isFinite(seconds)
		? Math.max(0, seconds * 1_000)
		: Math.max(0, Date.parse(retryAfter) - Date.now());

	if (!Number.isFinite(milliseconds)) {
		return undefined;
	}

	return Math.min(milliseconds, maxRetryDelayMs);
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) {
		throw new RequestCancelledError();
	}

	if (milliseconds <= 0) {
		if (signal.aborted) {
			throw new RequestCancelledError();
		}
		return Promise.resolve();
	}

	return new Promise<void>((resolve, reject) => {
		let timeoutId: ReturnType<typeof setTimeout> | undefined;

		const onAbort = (): void => {
			if (timeoutId !== undefined) {
				clearTimeout(timeoutId);
			}
			signal.removeEventListener("abort", onAbort);
			reject(new RequestCancelledError());
		};

		timeoutId = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, milliseconds);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function cancelResponseBody(response: Response): void {
	const body = response.body;

	if (body === null) {
		return;
	}

	void Promise.resolve()
		.then(() => body.cancel())
		.catch(() => undefined);
}

function createEmptyResponseError(response: Response): TrackerApiError {
	return new TrackerApiError(
		"Yandex Tracker API returned an empty response",
		response.status,
		"",
		{ code: "INVALID_RESPONSE" },
	);
}

function createTimeoutError(timeoutMs: number | undefined): TrackerApiError {
	const duration =
		timeoutMs === undefined ? "the configured" : `${timeoutMs}ms`;
	return new TrackerApiError(
		`Yandex Tracker API request timed out after ${duration}`,
		0,
		"",
		{ code: "TIMEOUT" },
	);
}

function createAbortError(): TrackerApiError {
	return new TrackerApiError("Yandex Tracker API request was aborted", 0, "", {
		code: "ABORTED",
	});
}

function normalizeTimeout(value: number | undefined): number | undefined {
	if (value === undefined) {
		return undefined;
	}

	return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeNonNegativeInteger(
	value: number | undefined,
	fallback: number,
): number {
	return value !== undefined && Number.isInteger(value) && value >= 0
		? value
		: fallback;
}

function redact(value: string, token: string): string {
	if (!token) {
		return value;
	}

	return value
		.replaceAll(token, "[REDACTED]")
		.replaceAll(encodeURIComponent(token), "[REDACTED]");
}

class RequestCancelledError extends Error {}
