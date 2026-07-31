import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { normalizeOpaqueIdentifier } from "../tracker/identifiers.ts";
import {
	type LinkPage,
	type LinkPageRequest,
	paginateLinks,
} from "../tracker/pagination.ts";
import {
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import {
	buildAddCommentRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
	normalizeCommentLimit,
	normalizeCommentPageSize,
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

/** Adapter that keeps comments out of the legacy TrackerClient surface. */
export class TrackerCommentsClient implements CommentsRequestClient {
	constructor(private readonly config: TrackerConfig) {}

	get baseUrl(): string {
		return this.config.baseUrl;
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
	assertOptions(options, "List comments options");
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
	assertOptions(options, "Add comment options");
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

/** Edit one comment. The issue argument is not required by the v3 endpoint. */
export async function editComment(
	commentId: string,
	input: EditCommentInput,
	options?: EditCommentOptions,
): Promise<Comment>;
/** Compatibility overload for callers that retain the CLI's issue context. */
export async function editComment(
	_issue: string,
	commentId: string,
	input: EditCommentInput,
	options?: EditCommentOptions,
): Promise<Comment>;
export async function editComment(
	first: string,
	second: string | EditCommentInput,
	third?: EditCommentInput | EditCommentOptions,
	fourth?: EditCommentOptions,
): Promise<Comment> {
	let commentId: string;
	let input: EditCommentInput;
	let options: EditCommentOptions | undefined;
	if (typeof second === "string") {
		normalizeOpaqueIdentifier(first);
		commentId = second;
		input = third as EditCommentInput;
		options = fourth;
	} else {
		commentId = first;
		input = second;
		options = third as EditCommentOptions | undefined;
	}
	assertOptions(options ?? {}, "Edit comment options");
	const built = buildEditCommentRequest(commentId, input);
	const client = resolveClient(options ?? {});
	const result = await client.request<Comment>(built.path, {
		...requestControls(options ?? {}),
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
	commentId: string,
	options?: DeleteCommentOptions,
): Promise<null>;
/** Compatibility overload for callers that retain the CLI's issue context. */
export async function deleteComment(
	_issue: string,
	commentId: string,
	options?: DeleteCommentOptions,
): Promise<null>;
export async function deleteComment(
	first: string,
	second?: string | DeleteCommentOptions,
	third?: DeleteCommentOptions,
): Promise<null> {
	let commentId: string;
	let options: DeleteCommentOptions | undefined;
	if (typeof second === "string") {
		normalizeOpaqueIdentifier(first);
		commentId = second;
		options = third;
	} else {
		commentId = first;
		options = second as DeleteCommentOptions | undefined;
	}
	assertOptions(options ?? {}, "Delete comment options");
	const built = buildDeleteCommentRequest(commentId);
	const client = resolveClient(options ?? {});
	await client.request(built.path, {
		...requestControls(options ?? {}),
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
	if (options.client !== undefined) return options.client;
	const config = options.config ?? getTrackerConfig();
	return createCommentsClient(config);
}

function requestControls(
	options: CommentsServiceOptions,
): CommentRequestControls {
	return {
		...(options.request ?? {}),
		...(options.controls ?? {}),
		...(options.headers === undefined ? {} : { headers: options.headers }),
		...(options.timeoutMs === undefined
			? {}
			: { timeoutMs: options.timeoutMs }),
		...(options.signal === undefined ? {} : { signal: options.signal }),
		...(options.maxRetries === undefined
			? {}
			: { maxRetries: options.maxRetries }),
		...(options.maxRetryDelayMs === undefined
			? {}
			: { maxRetryDelayMs: options.maxRetryDelayMs }),
	};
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

function assertOptions(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	if (
		value === null ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Object.prototype
	) {
		throw new CliError(
			`${label} must be a plain object.`,
			1,
			"INVALID_ARGUMENT",
		);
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
