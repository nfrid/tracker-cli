export {
	addIssueLink,
	createIssueLinksClient,
	deleteIssueLink,
	listIssueLinks,
	TrackerIssueLinksClient,
} from "./client.ts";
export {
	assertPlainDataRecord,
	buildAddIssueLinkRequest,
	buildDeleteIssueLinkRequest,
	buildListIssueLinksRequest,
	normalizeIssueLinkIdentifier,
	normalizeIssueLinkLimit,
	normalizeIssueLinkRelationship,
	rejectUnknownKeys,
} from "./requests.ts";
export {
	type IssueLink,
	issueLinkSchema,
	issueLinksResponseSchema,
} from "./schemas.ts";
export type {
	AddIssueLinkInput,
	AddIssueLinkOptions,
	BuiltAddIssueLinkRequest,
	BuiltDeleteIssueLinkRequest,
	BuiltListIssueLinksRequest,
	DeleteIssueLinkOptions,
	IssueLinkHeaders,
	IssueLinkRelationship,
	IssueLinkRequestControls,
	IssueLinkResponse,
	IssueLinksClient,
	IssueLinksRequestClient,
	IssueLinksServiceOptions,
	ListIssueLinksOptions,
} from "./types.ts";
export {
	DEFAULT_ISSUE_LINKS_LIMIT,
	ISSUE_LINK_RELATIONSHIPS,
	MAX_ISSUE_LINKS_LIMIT,
} from "./types.ts";
