import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerQuery,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { Worklog } from "./schemas.ts";

export const DEFAULT_WORKLOGS_LIMIT = 100;
export const MAX_WORKLOGS_LIMIT = 1_000;

export type WorklogBodyInput = {
	duration: string;
	comment?: string;
};

export type AddWorklogInput = WorklogBodyInput & { start: string };
export type EditWorklogInput = WorklogBodyInput;
export type WorklogInput = AddWorklogInput;

export type WorklogDateRangeInput = {
	from?: string;
	to?: string;
};

/** Filter spelling used by the programmatic API. */
export type SearchWorklogsInput = {
	createdBy?: string;
	from?: string;
	to?: string;
	/** Also accepts the exact v3 nested request spelling. */
	createdAt?: WorklogDateRangeInput;
};

export type BuiltListWorklogsRequest = {
	method: "GET";
	path: `/issues/${string}/worklog`;
};
export type BuiltSearchWorklogsRequest = {
	method: "POST";
	path: "/worklog/_search";
	body: JsonObject;
};
export type BuiltAddWorklogRequest = {
	method: "POST";
	path: `/issues/${string}/worklog`;
	body: JsonObject;
};
export type BuiltEditWorklogRequest = {
	method: "PATCH";
	path: `/issues/${string}/worklog/${string}`;
	body: JsonObject;
};
export type BuiltDeleteWorklogRequest = {
	method: "DELETE";
	path: `/issues/${string}/worklog/${string}`;
};

export type WorklogsRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
	baseUrl?: string;
};
export type WorklogsClient = WorklogsRequestClient;

export type WorklogRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;

export type WorklogsServiceOptions = WorklogRequestControls & {
	config?: TrackerConfig;
	client?: WorklogsRequestClient;
	request?: WorklogRequestControls;
	controls?: WorklogRequestControls;
	baseUrl?: string;
};

export type ListWorklogsOptions = WorklogsServiceOptions & {
	limit?: number;
};
export type SearchWorklogsOptions = WorklogsServiceOptions & {
	limit?: number;
};
export type AddWorklogOptions = WorklogsServiceOptions;
export type EditWorklogOptions = WorklogsServiceOptions;
export type DeleteWorklogOptions = WorklogsServiceOptions;

export type WorklogQuery = TrackerQuery;
export type WorklogResponse = Worklog;
export type WorklogHeaders = TrackerHeaders;
