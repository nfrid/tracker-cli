import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	TrackerClient,
	type TrackerSearchRequestControls,
} from "../tracker/client.ts";
import type { JsonObject } from "../tracker/schemas.ts";

export const DEFAULT_SEARCH_LIMIT = 50;
export const MAX_SEARCH_LIMIT = 1_000;
export const SEARCH_PAGE_SIZE = 50;

export type SearchFields = string[] | "all";
export type SearchSortDirection = "asc" | "desc";
export type SearchSort = {
	field: string;
	direction: SearchSortDirection;
};

export type SearchInput = {
	/** Raw TQL. When present, structured filters are not allowed. */
	query?: string;
	queue?: string;
	assignee?: string;
	status?: string;
	sprint?: string;
	closed?: boolean;
	sort?: SearchSort[];
	fields?: SearchFields;
	limit?: number;
};

/** Pagination mechanics accepted only by the pure request builder. */
export type SearchPagination = {
	page?: number;
	perPage?: number;
};

export type BuiltSearchRequest = {
	method: "POST";
	path: "/issues/_search";
	body: { query: string };
	query: Record<string, string>;
};

export type SearchClient = Pick<TrackerClient, "searchIssues" | "countIssues">;

export type SearchOptions = TrackerSearchRequestControls & {
	config?: TrackerConfig;
	client?: SearchClient;
	/** Optional grouped request controls for callers that prefer this shape. */
	request?: TrackerSearchRequestControls;
	controls?: TrackerSearchRequestControls;
};

const SORT_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9_.]*$/;

/** Parse the CLI sort syntax without doing any network work. */
export function parseSearchSort(value: string): SearchSort[] {
	if (typeof value !== "string" || value.trim() === "") {
		throw invalidArgument("Sort must include field:asc or field:desc.");
	}

	const parts = value.split(",");
	const result: SearchSort[] = [];
	for (const part of parts) {
		const item = part.trim();
		const match = /^(.*):(asc|desc)$/i.exec(item);
		if (!match || !SORT_FIELD_PATTERN.test(match[1] ?? "")) {
			throw invalidArgument(
				"Sort must use field:asc or field:desc for every field.",
			);
		}
		result.push({
			field: match[1] as string,
			direction: (match[2] as string).toLowerCase() as SearchSortDirection,
		});
	}
	return result;
}

/** Build the exact Tracker search request, without performing I/O. */
export function buildSearchRequest(
	input: SearchInput = {},
	pagination: SearchPagination = {},
): BuiltSearchRequest {
	validateSearchInput(input);
	validatePagination(pagination);
	const query = buildTql(input);
	const limit = validateLimit(input.limit);
	const page = pagination.page ?? 1;
	const perPage = pagination.perPage ?? Math.min(limit, SEARCH_PAGE_SIZE);
	validatePageValue(page, "page");
	validatePageValue(perPage, "perPage");

	const fields = buildFields(input.fields);
	return {
		method: "POST",
		path: "/issues/_search",
		body: { query },
		query: {
			page: String(page),
			perPage: String(perPage),
			...(fields === undefined ? {} : { fields }),
		},
	};
}

/** Search issues, stopping at the requested limit without an extra page. */
export async function searchIssues(
	input: SearchInput = {},
	options: SearchOptions = {},
): Promise<JsonObject[]> {
	validateSearchInput(input);
	const limit = validateLimit(input.limit);
	const config = resolveSearchConfig(input, options);
	const client = options.client ?? new TrackerClient(config as TrackerConfig);
	const effectiveInput = applyConfiguredQueue(input, config);
	const controls = mergeRequestControls(options);
	const results: JsonObject[] = [];
	let page = 1;
	let totalPages: number | undefined;
	let totalCount: number | undefined;

	while (results.length < limit) {
		const perPage = Math.min(SEARCH_PAGE_SIZE, limit - results.length);
		const built = buildSearchRequest(effectiveInput, { page, perPage });
		const pageItems = await client.searchIssues(built.body, {
			...controls,
			query: built.query,
			onResponse: composeObservers((response) => {
				const nextTotalPages = readTotalPages(response.headers);
				const nextTotalCount = readTotalCount(response.headers);
				if (nextTotalPages !== undefined) {
					totalPages =
						totalPages === undefined
							? nextTotalPages
							: Math.min(totalPages, nextTotalPages);
				}
				if (nextTotalCount !== undefined) {
					totalCount =
						totalCount === undefined
							? nextTotalCount
							: Math.min(totalCount, nextTotalCount);
				}
			}, controls.onResponse),
		});

		results.push(...pageItems.slice(0, limit - results.length));
		if (results.length >= limit || pageItems.length < perPage) break;
		if (totalCount !== undefined && results.length >= totalCount) break;
		if (totalPages !== undefined && page >= totalPages) break;
		page += 1;
	}

	return results;
}

/** Count issues with exactly one POST to the Tracker count endpoint. */
export async function countIssues(
	input: SearchInput = {},
	options: SearchOptions = {},
): Promise<number> {
	validateSearchInput(input);
	if (
		input.fields !== undefined ||
		input.sort !== undefined ||
		input.limit !== undefined
	) {
		throw invalidArgument("Count does not support fields, sort, or limit.");
	}

	const config = resolveSearchConfig(input, options);
	const client = options.client ?? new TrackerClient(config as TrackerConfig);
	const controls = mergeRequestControls(options);
	const built = buildSearchRequest(applyConfiguredQueue(input, config), {
		page: 1,
		perPage: SEARCH_PAGE_SIZE,
	});
	const { query: _query, ...countControls } = controls;
	return client.countIssues({ query: built.body.query }, countControls);
}

function validateSearchInput(input: unknown): asserts input is SearchInput {
	if (!isRecord(input)) {
		throw invalidArgument("Search input must be an object.");
	}
	if (Object.hasOwn(input, "page") || Object.hasOwn(input, "perPage")) {
		throw invalidArgument(
			"Pagination is only supported by the request builder.",
		);
	}

	const stringFields = [
		["query", input.query],
		["queue", input.queue],
		["assignee", input.assignee],
		["status", input.status],
		["sprint", input.sprint],
	] as const;
	for (const [name, value] of stringFields) {
		if (value === undefined) continue;
		if (typeof value !== "string") {
			throw invalidArgument(`${name} must be a string.`);
		}
		if (name === "query") validateRawQuery(value);
		else validateStructuredValue(value, name);
	}

	if (input.closed !== undefined && typeof input.closed !== "boolean") {
		throw invalidArgument("closed must be a boolean.");
	}
	validateSort(input.sort);
	if (input.fields !== undefined) {
		if (input.fields !== "all" && !Array.isArray(input.fields)) {
			throw invalidArgument("Fields must be an array or 'all'.");
		}
		buildFields(input.fields);
	}
	if (input.limit !== undefined) {
		if (typeof input.limit !== "number") {
			throw invalidArgument("limit must be a number.");
		}
		validateLimit(input.limit);
	}
}

function validateSort(sort: unknown): void {
	if (sort === undefined) return;
	if (!Array.isArray(sort) || sort.length === 0) {
		throw invalidArgument("Sort must include at least one field.");
	}
	for (const item of sort) {
		if (!isRecord(item) || typeof item.field !== "string") {
			throw invalidArgument("Sort contains an invalid field.");
		}
		if (item.direction !== "asc" && item.direction !== "desc") {
			throw invalidArgument("Sort direction must be asc or desc.");
		}
		if (!SORT_FIELD_PATTERN.test(item.field)) {
			throw invalidArgument("Sort contains an invalid field.");
		}
	}
}

function validatePagination(
	pagination: unknown,
): asserts pagination is SearchPagination {
	if (!isRecord(pagination)) {
		throw invalidArgument("Pagination must be an object.");
	}
	if (pagination.page !== undefined && typeof pagination.page !== "number") {
		throw invalidArgument("page must be a number.");
	}
	if (
		pagination.perPage !== undefined &&
		typeof pagination.perPage !== "number"
	) {
		throw invalidArgument("perPage must be a number.");
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildTql(input: SearchInput): string {
	if (input.query !== undefined) {
		validateRawQuery(input.query);
		if (hasStructuredFilters(input)) {
			throw invalidArgument(
				"Raw query cannot be combined with structured filters.",
			);
		}
		return input.query;
	}

	const clauses: string[] = [];
	clauses.push(`Queue: ${quoteStructured(input.queue, "queue")}`);
	appendValueClause(clauses, "Assignee", input.assignee, "assignee");
	appendValueClause(clauses, "Status", input.status, "status");
	appendValueClause(clauses, "Sprint", input.sprint, "sprint");
	clauses.push(
		`Resolution: ${input.closed === true ? "notEmpty()" : "empty()"}`,
	);

	if (input.sort !== undefined) {
		if (input.sort.length === 0) {
			throw invalidArgument("Sort must include at least one field.");
		}
		const sort = input.sort.map((item) => {
			if (!item || !SORT_FIELD_PATTERN.test(item.field)) {
				throw invalidArgument("Sort contains an invalid field.");
			}
			if (item.direction !== "asc" && item.direction !== "desc") {
				throw invalidArgument("Sort direction must be asc or desc.");
			}
			return `${item.field} ${item.direction.toUpperCase()}`;
		});
		clauses.push(`"Sort By": ${sort.join(", ")}`);
	}

	return clauses.join(" ");
}

function appendValueClause(
	clauses: string[],
	name: string,
	value: string | undefined,
	label: string,
): void {
	if (value !== undefined)
		clauses.push(`${name}: ${quoteStructured(value, label)}`);
}

function quoteStructured(value: string | undefined, label: string): string {
	const trimmed = validateStructuredValue(value, label);
	return `"${trimmed.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function validateStructuredValue(
	value: string | undefined,
	label: string,
): string {
	if (value === undefined) {
		if (label === "queue")
			throw new CliError(
				"A Tracker queue is required for structured search.",
				1,
				"CONFIG_ERROR",
			);
		throw invalidArgument(`${label} must not be empty.`);
	}
	if (typeof value !== "string") {
		throw invalidArgument(`${label} must be a string.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0 || hasUnsafeString(trimmed)) {
		throw invalidArgument(`${label} contains an invalid value.`);
	}
	return trimmed;
}

function validateRawQuery(value: string): void {
	if (value.trim().length === 0 || hasUnpairedSurrogate(value)) {
		throw invalidArgument("Query must not be empty.");
	}
}

function hasStructuredFilters(input: SearchInput): boolean {
	return (
		input.queue !== undefined ||
		input.assignee !== undefined ||
		input.status !== undefined ||
		input.sprint !== undefined ||
		input.closed !== undefined ||
		input.sort !== undefined
	);
}

function buildFields(fields: SearchFields | undefined): string | undefined {
	if (fields === undefined || fields === "all") return undefined;
	if (!Array.isArray(fields) || fields.length === 0) {
		throw invalidArgument(
			"Fields must include at least one field name or 'all'.",
		);
	}
	const normalized = fields.map((field) => {
		if (typeof field !== "string") {
			throw invalidArgument("Fields must contain only strings.");
		}
		const value = validateStructuredValue(field, "field");
		if (value.includes(","))
			throw invalidArgument("Fields contain an invalid value.");
		return value;
	});
	if (normalized.includes("all")) {
		if (normalized.length === 1) return undefined;
		throw invalidArgument("Fields value 'all' must be used alone.");
	}
	return normalized.join(",");
}

function validateLimit(value: number | undefined): number {
	const limit = value ?? DEFAULT_SEARCH_LIMIT;
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
		throw invalidArgument("Limit must be an integer from 1 to 1000.");
	}
	return limit;
}

function validatePageValue(value: number, name: string): void {
	if (!Number.isSafeInteger(value) || value < 1 || value > MAX_SEARCH_LIMIT) {
		throw invalidArgument(`${name} must be a positive integer.`);
	}
}

function hasUnsafeString(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
	}
	return hasUnpairedSurrogate(value);
}

function hasUnpairedSurrogate(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next < 0xdc00 || next > 0xdfff || Number.isNaN(next)) return true;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return true;
		}
	}
	return false;
}

function resolveSearchConfig(
	input: SearchInput,
	options: SearchOptions,
): TrackerConfig | undefined {
	if (options.config !== undefined) return options.config;
	if (options.client === undefined || needsConfiguredQueue(input)) {
		return getTrackerConfig();
	}
	return undefined;
}

function needsConfiguredQueue(input: SearchInput): boolean {
	return input.query === undefined && input.queue === undefined;
}

function applyConfiguredQueue(
	input: SearchInput,
	config: TrackerConfig | undefined,
): SearchInput {
	if (input.query !== undefined || input.queue !== undefined) return input;
	return { ...input, queue: config?.queue };
}

function mergeRequestControls(
	options: SearchOptions,
): TrackerSearchRequestControls {
	const {
		config: _config,
		client: _client,
		request,
		controls,
		...direct
	} = options;
	return { ...controls, ...request, ...direct };
}

function composeObservers(
	first: TrackerSearchRequestControls["onResponse"],
	second: TrackerSearchRequestControls["onResponse"],
): TrackerSearchRequestControls["onResponse"] {
	return (response) => {
		first?.(response);
		second?.(response);
	};
}

function readTotalPages(headers: Headers): number | undefined {
	const value = parseHeaderInteger(headers.get("X-Total-Pages"), false);
	return value;
}

function readTotalCount(headers: Headers): number | undefined {
	return parseHeaderInteger(headers.get("X-Total-Count"), true);
}

function parseHeaderInteger(
	value: string | null,
	allowZero: boolean,
): number | undefined {
	if (value === null || !/^\d+$/.test(value.trim())) return undefined;
	const parsed = Number(value.trim());
	if (!Number.isSafeInteger(parsed) || (!allowZero && parsed < 1))
		return undefined;
	return parsed;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
