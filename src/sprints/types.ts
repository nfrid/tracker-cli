import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { JsonObject, TrackerIssue } from "../tracker/schemas.ts";
import type { Sprint } from "./schemas.ts";

export const DEFAULT_SPRINTS_LIMIT = 100;
export const MAX_SPRINTS_LIMIT = 1_000;

export type SprintIdentifier = string | number;
export type BoardIdentifier = string | number;

export type BuiltListBoardSprintsRequest = {
	method: "GET";
	path: `/boards/${string}/sprints`;
};
export type BuiltGetSprintRequest = {
	method: "GET";
	path: `/sprints/${string}`;
};
export type BuiltReplaceIssueSprintsRequest = {
	method: "PATCH";
	path: `/issues/${string}`;
	body: JsonObject;
};
export type BuiltClearIssueSprintsRequest = BuiltReplaceIssueSprintsRequest;

export type SprintsRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
	baseUrl?: string;
};
export type TrackerSprintClient = SprintsRequestClient;
export type SprintsClient = SprintsRequestClient;

export type SprintRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;
export type SprintsServiceOptions = SprintRequestControls & {
	config?: TrackerConfig;
	client?: SprintsRequestClient;
	request?: SprintRequestControls;
	controls?: SprintRequestControls;
};
export type ListBoardSprintsOptions = SprintsServiceOptions & {
	limit?: number;
};
export type GetSprintOptions = SprintsServiceOptions;
export type ReplaceIssueSprintsOptions = SprintsServiceOptions;
export type ClearIssueSprintsOptions = SprintsServiceOptions;

export type SprintHeaders = TrackerHeaders;
export type SprintResponse = Sprint;
export type IssueSprintsResponse = TrackerIssue;

export type SprintMutationIds = readonly string[];
