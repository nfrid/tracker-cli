import type { z } from "zod";
import type { TrackerConfig } from "../config.ts";
import {
	type IssueWithComments,
	issueWithCommentsSchema,
	type JsonObject,
	type JsonValue,
	jsonArraySchema,
	jsonObjectSchema,
} from "./schemas.ts";

export class TrackerApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly responseBody: string,
	) {
		super(message);
		this.name = "TrackerApiError";
	}
}

const COMMENTS_PER_PAGE = 100;

export class TrackerClient {
	constructor(private readonly config: TrackerConfig) {}

	async getIssue(issueKey: string): Promise<JsonObject> {
		return this.getJson(
			`/issues/${encodeURIComponent(issueKey)}`,
			jsonObjectSchema,
		);
	}

	async getIssueComments(issueKey: string): Promise<JsonValue[]> {
		return this.getPaginatedJson(
			`/issues/${encodeURIComponent(issueKey)}/comments`,
			COMMENTS_PER_PAGE,
			jsonArraySchema,
		);
	}

	async getIssueWithComments(issueKey: string): Promise<IssueWithComments> {
		const [issue, comments] = await Promise.all([
			this.getIssue(issueKey),
			this.getIssueComments(issueKey),
		]);

		return issueWithCommentsSchema.parse({
			...issue,
			comments,
		});
	}

	private async getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
		const response = await this.get(path);

		return schema.parse(await response.json());
	}

	private async getPaginatedJson<T>(
		path: string,
		perPage: number,
		schema: z.ZodType<T[]>,
	): Promise<T[]> {
		const items: T[] = [];
		let page = 1;
		let totalPages: number | undefined;

		while (totalPages === undefined || page <= totalPages) {
			const response = await this.get(path, {
				page: String(page),
				perPage: String(perPage),
			});
			const pageItems = schema.parse(await response.json());

			items.push(...pageItems);

			totalPages ??= readTotalPagesHeader(response.headers, perPage);

			if (totalPages === undefined && pageItems.length < perPage) {
				break;
			}

			page += 1;
		}

		return items;
	}

	async getRaw(
		path: string,
		searchParams: Record<string, string> = {},
		headers: Record<string, string> = {},
	): Promise<Response> {
		const url = this.createUrl(path, searchParams);
		const response = await fetch(url, {
			headers: { ...this.createHeaders(), ...headers },
		});

		if (!response.ok) {
			const body = await response.text();

			throw new TrackerApiError(
				`Yandex Tracker API request failed with ${response.status} ${response.statusText}`,
				response.status,
				body,
			);
		}

		return response;
	}

	private async get(
		path: string,
		searchParams: Record<string, string> = {},
	): Promise<Response> {
		return this.getRaw(path, searchParams);
	}

	private createUrl(path: string, searchParams: Record<string, string>): URL {
		const baseUrl = this.config.baseUrl.endsWith("/")
			? this.config.baseUrl.slice(0, -1)
			: this.config.baseUrl;
		const url =
			path.startsWith("http://") || path.startsWith("https://")
				? new URL(path)
				: new URL(`${baseUrl}${path}`);

		for (const [key, value] of Object.entries(searchParams)) {
			url.searchParams.set(key, value);
		}

		return url;
	}

	private createHeaders(): Record<string, string> {
		return {
			Accept: "application/json",
			Authorization: `${this.authScheme()} ${this.config.token}`,
			...this.organizationHeader(),
		};
	}

	private authScheme(): "OAuth" | "Bearer" {
		return this.config.authType === "oauth" ? "OAuth" : "Bearer";
	}

	private organizationHeader(): Record<string, string> {
		if (this.config.cloudOrgId) {
			return { "X-Cloud-Org-ID": this.config.cloudOrgId };
		}

		if (this.config.orgId) {
			return { "X-Org-ID": this.config.orgId };
		}

		return {};
	}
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
