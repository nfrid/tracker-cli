import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	type LinkPage,
	type LinkPageRequest,
	paginateLinks,
} from "../tracker/pagination.ts";
import {
	isValidTrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	assertPlainDataRecord,
	buildAddCommentRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
	normalizeCommentLimit,
	normalizeCommentPageSize,
	readDataProperty,
	rejectUnknownKeys,
} from "./requests.ts";
import {
	type Comment,
	commentSchema,
	commentsResponseSchema,
} from "./schemas.ts";
import type {
	AddCommentInput,
	AddCommentOptions,
	CommentRequestControls,
	CommentsRequestClient,
	CommentsServiceOptions,
	DeleteCommentOptions,
	EditCommentInput,
	EditCommentOptions,
	ListCommentsOptions,
} from "./types.ts";
import {
	DEFAULT_COMMENTS_LIMIT,
	DEFAULT_COMMENTS_PAGE_SIZE,
	DEFAULT_COMMENTS_SAFETY_CAP,
} from "./types.ts";

const DEFAULT_COMMENTS_BASE_URL = "https://api.tracker.yandex.net/v3";
const DEFAULT_MAX_READ_RETRIES = 2;

/** Adapter that keeps comments out of the legacy TrackerClient surface. */
export class TrackerCommentsClient implements CommentsRequestClient {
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

export function createCommentsClient(
	config: TrackerConfig,
): TrackerCommentsClient {
	return new TrackerCommentsClient(config);
}

/** List v3 comments, following validated Link relations until the limit. */
export async function listComments(
	issue: string,
	options: ListCommentsOptions = {},
): Promise<Comment[]> {
	assertServiceOptions(options, "List comments options", [
		...SHARED_SERVICE_OPTION_KEYS,
		"limit",
		"perPage",
		"pageSize",
		"safetyCap",
		"expand",
		"id",
	]);
	const limit = normalizeCommentLimit(
		options.limit === undefined ? DEFAULT_COMMENTS_LIMIT : options.limit,
	);
	const safetyCap = normalizeSafetyCap(options.safetyCap);
	const pageSize = resolvePageSize(options);
	const built = buildListCommentsRequest(issue, {
		expand: options.expand,
		id: options.id,
		perPage: Math.min(pageSize, limit),
	});
	const client = resolveClient(options);
	const baseUrl =
		options.baseUrl ??
		client.baseUrl ??
		options.config?.baseUrl ??
		DEFAULT_COMMENTS_BASE_URL;

	return paginateLinks<Comment>(
		async ({ next, page, limit: remaining }: LinkPageRequest) => {
			const path = next?.href ?? built.path;
			const query =
				next === undefined
					? { ...built.query, perPage: Math.min(pageSize, remaining) }
					: undefined;
			return loadCommentPage(
				client,
				path,
				query,
				page === 0,
				baseUrl,
				requestControls(options),
			);
		},
		{
			baseUrl,
			version: "v3",
			allowEncodedPathSeparators: true,
			limit,
			pageSize,
			safetyCap,
		},
	);
}

/** Add one comment. Mutations always use maxRetries=0. */
export async function addComment(
	issue: string,
	input: AddCommentInput,
	options: AddCommentOptions = {},
): Promise<Comment> {
	assertServiceOptions(
		options,
		"Add comment options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildAddCommentRequest(issue, input);
	const client = resolveClient(options);
	const result = await client.request<Comment>(built.path, {
		...requestControls(options),
		method: built.method,
		version: "v3",
		query: built.query,
		body: built.body,
		maxRetries: 0,
		schema: commentSchema,
	});
	return requireComment(result);
}

/** Edit one comment through the issue-scoped v3 endpoint. */
export async function editComment(
	issue: string,
	commentId: string,
	input: EditCommentInput,
	options: EditCommentOptions = {},
): Promise<Comment> {
	assertServiceOptions(
		options,
		"Edit comment options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildEditCommentRequest(issue, commentId, input);
	const client = resolveClient(options);
	const result = await client.request<Comment>(built.path, {
		...requestControls(options),
		method: built.method,
		version: "v3",
		body: built.body,
		maxRetries: 0,
		schema: commentSchema,
	});
	return requireComment(result);
}

/** Delete one comment and normalize the documented 204 response to null. */
export async function deleteComment(
	issue: string,
	commentId: string,
	options: DeleteCommentOptions = {},
): Promise<null> {
	assertServiceOptions(
		options,
		"Delete comment options",
		SHARED_SERVICE_OPTION_KEYS,
	);
	const built = buildDeleteCommentRequest(issue, commentId);
	const client = resolveClient(options);
	await client.request(built.path, {
		...requestControls(options),
		method: built.method,
		version: "v3",
		maxRetries: 0,
	});
	return null;
}

async function loadCommentPage(
	client: CommentsRequestClient,
	path: string,
	query: Record<string, string | number> | undefined,
	isFirstPage: boolean,
	baseUrl: string,
	controls: CommentRequestControls,
): Promise<LinkPage<Comment>> {
	let responseUrl: string | undefined;
	let link: string | null = null;
	const result = await client.request<Comment[]>(path, {
		...controls,
		method: "GET",
		version: "v3",
		query,
		maxRetries: readRetryCount(controls),
		schema: commentsResponseSchema,
		onResponse: (response) => {
			responseUrl = response.url || undefined;
			link = response.headers.get("link") ?? response.headers.get("Link");
		},
	});
	if (result instanceof Response || result === undefined) {
		throw new CliError(
			"Tracker comments response was invalid.",
			1,
			"API_ERROR",
		);
	}
	return {
		items: result,
		next: link,
		// A mocked adapter may not provide Response.url. The first request's
		// URL is still deterministic, while later links carry their own URL.
		url:
			responseUrl ??
			(isFirstPage ? buildFallbackUrl(baseUrl, path, query) : path),
	};
}

function resolveClient(options: CommentsServiceOptions): CommentsRequestClient {
	const injected = readDataProperty(options, "client");
	if (injected.present && injected.value !== undefined) {
		return normalizeInjectedClient(injected.value);
	}
	const config = options.config ?? getTrackerConfig();
	return createCommentsClient(config);
}

function normalizeInjectedClient(value: unknown): CommentsRequestClient {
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
		const boundRequest = Function.prototype.bind.call(
			request.value,
			value,
		) as CommentsRequestClient["request"];
		return {
			request: boundRequest,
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

function invalidClient(): CliError {
	return new CliError(
		"Injected comments client must expose a callable request method and an optional string baseUrl.",
		1,
		"INVALID_ARGUMENT",
	);
}

function requestControls(
	options: CommentsServiceOptions,
): CommentRequestControls {
	const request = readDataProperty(options, "request");
	const controls = readDataProperty(options, "controls");
	return {
		...(request.value as CommentRequestControls | undefined),
		...(controls.value as CommentRequestControls | undefined),
		...(readDataProperty(options, "headers").present
			? {
					headers: readDataProperty(options, "headers")
						.value as CommentRequestControls["headers"],
				}
			: {}),
		...(readDataProperty(options, "timeoutMs").present
			? { timeoutMs: readDataProperty(options, "timeoutMs").value as number }
			: {}),
		...(readDataProperty(options, "signal").present
			? { signal: readDataProperty(options, "signal").value as AbortSignal }
			: {}),
		...(readDataProperty(options, "maxRetries").present
			? { maxRetries: readDataProperty(options, "maxRetries").value as number }
			: {}),
		...(readDataProperty(options, "maxRetryDelayMs").present
			? {
					maxRetryDelayMs: readDataProperty(options, "maxRetryDelayMs")
						.value as number,
				}
			: {}),
	};
}

function readRetryCount(controls: CommentRequestControls): number {
	const retries = controls.maxRetries;
	if (retries === undefined) return DEFAULT_MAX_READ_RETRIES;
	if (!Number.isSafeInteger(retries) || retries < 0) {
		throw new CliError(
			"maxRetries must be a non-negative integer.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return Math.min(retries, DEFAULT_MAX_READ_RETRIES);
}

function resolvePageSize(options: ListCommentsOptions): number {
	if (options.perPage !== undefined && options.pageSize !== undefined) {
		throw new CliError(
			"perPage and pageSize cannot be supplied together.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	const value =
		options.perPage ?? options.pageSize ?? DEFAULT_COMMENTS_PAGE_SIZE;
	return normalizeCommentPageSize(value);
}

function normalizeSafetyCap(value: unknown): number {
	if (value === undefined) return DEFAULT_COMMENTS_SAFETY_CAP;
	if (!Number.isSafeInteger(value) || (value as number) < 1) {
		throw new CliError(
			"Comment pagination safetyCap must be a positive integer.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return value as number;
}

function requireComment(value: unknown): Comment {
	if (value === undefined || value instanceof Response) {
		throw new CliError("Tracker comment response was invalid.", 1, "API_ERROR");
	}
	return commentSchema.parse(value);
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

function assertServiceOptions(
	value: unknown,
	label: string,
	allowedKeys: readonly string[],
): asserts value is Record<string, unknown> {
	assertPlainDataRecord(value, label);
	rejectUnknownKeys(value, allowedKeys, label);
	for (const nestedName of ["request", "controls"] as const) {
		const nested = readDataProperty(value, nestedName);
		if (nested.present && nested.value !== undefined) {
			assertPlainDataRecord(nested.value, `${label}.${nestedName}`);
			rejectUnknownKeys(
				nested.value,
				REQUEST_CONTROL_KEYS,
				`${label}.${nestedName}`,
			);
			const headers = readDataProperty(nested.value, "headers");
			if (headers.present) {
				assertSafeHeaders(headers.value, `${label}.${nestedName}.headers`);
			}
		}
	}
	const headers = readDataProperty(value, "headers");
	if (headers.present) assertSafeHeaders(headers.value, `${label}.headers`);
	const config = readDataProperty(value, "config");
	if (config.present && config.value !== undefined) {
		assertPlainDataRecord(config.value, `${label}.config`);
	}
}

function assertSafeHeaders(value: unknown, label: string): void {
	if (value === undefined) return;
	if (value instanceof Headers) {
		if (!isValidTrackerHeaders(value)) throw invalidHeaders(label);
		return;
	}
	if (Array.isArray(value)) {
		if (Object.getPrototypeOf(value) !== Array.prototype) {
			throw new CliError(
				`${label} must be a normal array.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
		assertSafeArrayDescriptors(value, label);
		const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
		if (!Number.isSafeInteger(length) || length < 0) {
			throw new CliError(
				`${label} must be a dense array.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
		for (let index = 0; index < length; index += 1) {
			const pair = Object.getOwnPropertyDescriptor(value, String(index));
			if (pair === undefined || !Object.hasOwn(pair, "value")) {
				throw new CliError(
					`${label} must be a dense array.`,
					1,
					"INVALID_ARGUMENT",
				);
			}
			if (
				!Array.isArray(pair.value) ||
				Object.getPrototypeOf(pair.value) !== Array.prototype
			) {
				throw new CliError(
					`${label} entries must be normal arrays.`,
					1,
					"INVALID_ARGUMENT",
				);
			}
			assertSafeArrayDescriptors(pair.value, `${label} entry`);
			const pairLength = Object.getOwnPropertyDescriptor(
				pair.value,
				"length",
			)?.value;
			if (pairLength !== 2) {
				throw new CliError(
					`${label} entries must contain two values.`,
					1,
					"INVALID_ARGUMENT",
				);
			}
			for (let pairIndex = 0; pairIndex < 2; pairIndex += 1) {
				const item = Object.getOwnPropertyDescriptor(
					pair.value,
					String(pairIndex),
				);
				if (
					item === undefined ||
					!Object.hasOwn(item, "value") ||
					typeof item.value !== "string"
				) {
					throw new CliError(
						`${label} entries must be string data values.`,
						1,
						"INVALID_ARGUMENT",
					);
				}
			}
		}
		if (!isValidTrackerHeaders(value)) throw invalidHeaders(label);
		return;
	}
	assertSafeHeaderRecord(value, label);
	if (!isValidTrackerHeaders(value)) throw invalidHeaders(label);
}

function assertSafeHeaderRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, string> {
	if (
		value === null ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		(Object.getPrototypeOf(value) !== Object.prototype &&
			Object.getPrototypeOf(value) !== null)
	) {
		throw invalidHeaders(label);
	}
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidHeaders(label);
		}
	}
	for (const key of Object.keys(value)) {
		const item = readDataProperty(value as Record<string, unknown>, key);
		if (typeof item.value !== "string") throw invalidHeaders(label);
	}
}

function invalidHeaders(label: string): CliError {
	return new CliError(
		`${label} must contain valid Tracker headers.`,
		1,
		"INVALID_ARGUMENT",
	);
}

function assertSafeArrayDescriptors(value: unknown[], label: string): void {
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw new CliError(
				`${label} must not contain accessor properties.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
		if (key === Symbol.iterator) {
			throw new CliError(
				`${label} must not define a custom iterator.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
}

function buildFallbackUrl(
	baseUrl: string,
	path: string,
	query: Record<string, string | number> | undefined,
): string {
	try {
		const base = new URL(baseUrl);
		const pathname =
			base.pathname.endsWith("/") && base.pathname !== "/"
				? base.pathname.slice(0, -1)
				: base.pathname;
		const root = /\/v\d+$/i.test(pathname)
			? pathname.replace(/\/v\d+$/i, "/v3")
			: `${pathname === "/" ? "" : pathname}/v3`;
		const url = new URL(
			`${root}${path.startsWith("/") ? path : `/${path}`}`,
			base.origin,
		);
		for (const [key, value] of Object.entries(query ?? {})) {
			if (value !== undefined) url.searchParams.set(key, String(value));
		}
		return url.href;
	} catch {
		return path;
	}
}
