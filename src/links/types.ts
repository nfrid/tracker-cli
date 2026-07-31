import type { TrackerConfig } from "../config.ts";
import type {
	TrackerHeaders,
	TrackerRequestOptions,
} from "../tracker/request.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { IssueLink } from "./schemas.ts";

export const ISSUE_LINK_RELATIONSHIPS = [
	"relates",
	"is dependent by",
	"depends on",
	"is subtask for",
	"is parent task for",
	"duplicates",
	"is duplicated by",
	"is epic of",
	"has epic",
] as const;

export type IssueLinkRelationship = (typeof ISSUE_LINK_RELATIONSHIPS)[number];
export type LinkRelationship = IssueLinkRelationship;

export const DEFAULT_ISSUE_LINKS_LIMIT = 100;
export const MAX_ISSUE_LINKS_LIMIT = 1_000;
export const DEFAULT_LINKS_LIMIT = DEFAULT_ISSUE_LINKS_LIMIT;
export const MAX_LINKS_LIMIT = MAX_ISSUE_LINKS_LIMIT;

/** The official v3 add-link body; `issue` is the linked issue identifier. */
export type AddIssueLinkInput = {
	relationship: IssueLinkRelationship;
	issue: string;
};
export type AddLinkInput = AddIssueLinkInput;

export type BuiltListIssueLinksRequest = {
	method: "GET";
	path: `/issues/${string}/links`;
};
export type BuiltAddIssueLinkRequest = {
	method: "POST";
	path: `/issues/${string}/links`;
	body: JsonObject;
};
export type BuiltDeleteIssueLinkRequest = {
	method: "DELETE";
	path: `/issues/${string}/links/${string}`;
};

export type LinksRequestClient = {
	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response>;
	baseUrl?: string;
};
export type IssueLinksRequestClient = LinksRequestClient;
export type IssueLinksClient = LinksRequestClient;
export type LinksClient = LinksRequestClient;
export type Link = IssueLink;

export type IssueLinkRequestControls = Pick<
	TrackerRequestOptions,
	"headers" | "timeoutMs" | "signal" | "maxRetries" | "maxRetryDelayMs"
>;
export type IssueLinksServiceOptions = IssueLinkRequestControls & {
	config?: TrackerConfig;
	client?: LinksRequestClient;
	request?: IssueLinkRequestControls;
	controls?: IssueLinkRequestControls;
	baseUrl?: string;
};
export type ListIssueLinksOptions = IssueLinksServiceOptions & {
	limit?: number;
};
export type AddIssueLinkOptions = IssueLinksServiceOptions;
export type DeleteIssueLinkOptions = IssueLinksServiceOptions;
export type LinksServiceOptions = IssueLinksServiceOptions;
export type ListLinksOptions = ListIssueLinksOptions;
export type AddLinkOptions = AddIssueLinkOptions;
export type DeleteLinkOptions = DeleteIssueLinkOptions;

export type IssueLinkHeaders = TrackerHeaders;
export type IssueLinkResponse = IssueLink;
