import type { TrackerConfig } from "../config.ts";

export const DEFAULT_ISSUE_FIELDS = [
	"summary",
	"description",
	"comments",
	"mergeRequests",
] as const;

export const ALL_ISSUE_FIELDS = "all";

export type IssueFields = string[] | typeof ALL_ISSUE_FIELDS;

export type GetIssueOptions = {
	fields?: IssueFields;
	config?: TrackerConfig;
};
