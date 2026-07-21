import type { TrackerClient } from "../tracker/client.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";
import {
	DERIVED_MERGE_REQUESTS_FIELD,
	filterVisibleComments,
	inferMergeRequests,
} from "./merge-requests.ts";
import { ALL_ISSUE_FIELDS, type IssueFields } from "./types.ts";

export async function loadIssueFields(
	tracker: TrackerClient,
	issueKey: string,
	fields: IssueFields,
): Promise<JsonObject> {
	if (fields === ALL_ISSUE_FIELDS) {
		const issue = await tracker.getIssueWithComments(issueKey);

		if (Array.isArray(issue.comments)) {
			issue.comments = filterVisibleComments(issue.comments);
		}

		return issue;
	}

	const includeComments = fields.includes("comments");
	const includeMergeRequests = fields.includes(DERIVED_MERGE_REQUESTS_FIELD);
	const [issue, comments] = await Promise.all([
		fields.length === 1 && (includeComments || includeMergeRequests)
			? Promise.resolve({})
			: tracker.getIssue(issueKey),
		includeComments || includeMergeRequests
			? tracker.getIssueComments(issueKey)
			: Promise.resolve<JsonValue[]>([]),
	]);

	return pickFields(issue, fields, comments);
}

function pickFields(
	issue: JsonObject,
	fields: string[],
	comments: JsonValue[],
): JsonObject {
	const filteredIssue: JsonObject = {};

	for (const field of fields) {
		if (field === "comments") {
			filteredIssue.comments = filterVisibleComments(comments);
			continue;
		}

		if (field === DERIVED_MERGE_REQUESTS_FIELD) {
			filteredIssue[field] = inferMergeRequests(comments);
			continue;
		}

		const value = issue[field];

		if (value !== undefined) {
			filteredIssue[field] = value;
		}
	}

	return filteredIssue;
}
