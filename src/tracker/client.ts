import type { z } from "zod";
import type { TrackerConfig } from "../config.ts";
import {
	request,
	type TrackerHeaders,
	type TrackerRequestOptions,
} from "./request.ts";
import {
	type ExecuteTransitionResponse,
	executeTransitionResponseSchema,
	type IssueWithComments,
	issueCountResponseSchema,
	issueMutationResponseSchema,
	issueSearchResponseSchema,
	issueWithCommentsSchema,
	type JsonObject,
	type JsonValue,
	jsonArraySchema,
	jsonObjectSchema,
	resolutionsResponseSchema,
	type TrackerResolution,
	type TrackerTransition,
	transitionsResponseSchema,
} from "./schemas.ts";

export { TrackerApiError } from "./request.ts";

export type TrackerRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;

export type TrackerSearchRequestControls = TrackerRequestControls &
	Pick<TrackerRequestOptions, "query" | "onResponse">;

const COMMENTS_PER_PAGE = 100;

export class TrackerClient {
	constructor(private readonly config: TrackerConfig) {}

	async getIssue(
		issueKey: string,
		options: TrackerRequestControls = {},
	): Promise<JsonObject> {
		return this.getJson(
			`/issues/${encodeURIComponent(issueKey)}`,
			jsonObjectSchema,
			options,
		);
	}

	async getIssueComments(
		issueKey: string,
		options: TrackerRequestControls = {},
	): Promise<JsonValue[]> {
		return this.getPaginatedJson(
			`/issues/${encodeURIComponent(issueKey)}/comments`,
			COMMENTS_PER_PAGE,
			jsonArraySchema,
			options,
		);
	}

	async getIssueWithComments(
		issueKey: string,
		options: TrackerRequestControls = {},
	): Promise<IssueWithComments> {
		const [issue, comments] = await Promise.all([
			this.getIssue(issueKey, options),
			this.getIssueComments(issueKey, options),
		]);

		return issueWithCommentsSchema.parse({
			...issue,
			comments,
		});
	}

	/** Search is a read operation at the API level, but Tracker exposes it as POST. */
	async searchIssues(
		query: JsonObject = {},
		options: TrackerSearchRequestControls = {},
	): Promise<JsonObject[]> {
		return request<JsonObject[]>(this.config, "/issues/_search", {
			...options,
			method: "POST",
			body: query,
			retrySafeRead: true,
			schema: issueSearchResponseSchema,
		});
	}

	async countIssues(
		query: JsonObject = {},
		options: TrackerRequestControls = {},
	): Promise<number> {
		const count = await request<number | { count: number }>(
			this.config,
			"/issues/_count",
			{
				...options,
				method: "POST",
				body: query,
				retrySafeRead: true,
				schema: issueCountResponseSchema,
			},
		);
		return typeof count === "number" ? count : count.count;
	}

	async createIssue(
		issue: JsonObject,
		options: TrackerRequestControls = {},
	): Promise<JsonObject> {
		return request<JsonObject>(this.config, "/issues", {
			...options,
			method: "POST",
			body: issue,
			schema: issueMutationResponseSchema,
		});
	}

	async updateIssue(
		issueKey: string,
		changes: JsonObject,
		options: TrackerRequestControls = {},
	): Promise<JsonObject> {
		return request<JsonObject>(
			this.config,
			`/issues/${encodeURIComponent(issueKey)}`,
			{
				...options,
				method: "PATCH",
				body: changes,
				schema: issueMutationResponseSchema,
			},
		);
	}

	async getTransitions(
		issueKey: string,
		options: TrackerRequestControls = {},
	): Promise<TrackerTransition[]> {
		return request<TrackerTransition[]>(
			this.config,
			`/issues/${encodeURIComponent(issueKey)}/transitions`,
			{
				...options,
				method: "GET",
				schema: transitionsResponseSchema,
			},
		);
	}

	async executeTransition(
		issueKey: string,
		transitionId: string,
		body?: JsonObject,
		options: TrackerRequestControls = {},
	): Promise<TrackerTransition[] | JsonObject | undefined> {
		return request<ExecuteTransitionResponse>(
			this.config,
			`/issues/${encodeURIComponent(issueKey)}/transitions/${encodeURIComponent(transitionId)}/_execute`,
			{
				...options,
				method: "POST",
				body,
				allowEmpty: true,
				schema: executeTransitionResponseSchema,
			},
		);
	}

	async getIssueTransitions(
		issueKey: string,
		options: TrackerRequestControls = {},
	): Promise<TrackerTransition[]> {
		return this.getTransitions(issueKey, options);
	}

	async getResolutions(
		options: TrackerRequestControls = {},
	): Promise<TrackerResolution[]> {
		return request<TrackerResolution[]>(this.config, "/resolutions", {
			...options,
			method: "GET",
			schema: resolutionsResponseSchema,
		});
	}

	async getRaw(
		path: string,
		searchParams: Record<string, string> = {},
		headers: Record<string, string> = {},
		options: TrackerRequestControls = {},
	): Promise<Response> {
		return request(this.config, path, {
			...options,
			method: "GET",
			query: searchParams,
			headers: mergeHeaders(headers, options.headers),
		});
	}

	private async getJson<T>(
		path: string,
		schema: z.ZodType<T>,
		options: TrackerRequestControls,
	): Promise<T> {
		return request<T>(this.config, path, {
			...options,
			method: "GET",
			schema,
		});
	}

	private async getPaginatedJson<T>(
		path: string,
		perPage: number,
		schema: z.ZodType<T[]>,
		options: TrackerRequestControls,
	): Promise<T[]> {
		const items: T[] = [];
		let page = 1;
		let totalPages: number | undefined;

		while (totalPages === undefined || page <= totalPages) {
			let responseHeaders: Headers | undefined;
			const pageItems = await request<T[]>(this.config, path, {
				...options,
				method: "GET",
				query: {
					page: String(page),
					perPage: String(perPage),
				},
				onResponse: (response) => {
					responseHeaders = response.headers;
				},
				schema,
			});

			items.push(...pageItems);

			totalPages ??= readTotalPagesHeader(
				responseHeaders ?? new Headers(),
				perPage,
			);

			if (totalPages === undefined && pageItems.length < perPage) {
				break;
			}

			page += 1;
		}

		return items;
	}
}

function mergeHeaders(
	base: TrackerHeaders,
	extra: TrackerHeaders | undefined,
): Headers {
	const headers = new Headers(base);

	if (extra) {
		for (const [key, value] of new Headers(extra)) {
			headers.set(key, value);
		}
	}

	return headers;
}

function readTotalPagesHeader(
	headers: Headers,
	perPage: number,
): number | undefined {
	const totalPages = parsePositiveInteger(headers.get("X-Total-Pages"));

	if (totalPages !== undefined) {
		return totalPages;
	}

	const totalCount = parsePositiveInteger(headers.get("X-Total-Count"));

	if (totalCount === undefined) {
		return undefined;
	}

	return Math.ceil(totalCount / perPage);
}

function parsePositiveInteger(value: string | null): number | undefined {
	if (value === null) {
		return undefined;
	}

	const parsed = Number(value);

	if (!Number.isInteger(parsed) || parsed < 0) {
		return undefined;
	}

	return parsed;
}
