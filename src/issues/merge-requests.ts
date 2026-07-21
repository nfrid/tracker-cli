import { isJsonObject } from "../lib/json.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";

export const MR_COMMENT_PATTERN =
	/Merge request \(\((?<url>\S+) (?<repo>[^/)]+)\/(?<iid>\d+)\)\).*?\*\*!!\([^)]+\)(?<status>OPENED|CLOSED|MERGED)!!\*\*/;

export const DERIVED_MERGE_REQUESTS_FIELD = "mergeRequests";

export function filterVisibleComments(comments: JsonValue[]): JsonValue[] {
	return comments.filter((comment) => !isMergeRequestComment(comment));
}

export function isMergeRequestComment(comment: JsonValue): boolean {
	return (
		isJsonObject(comment) &&
		typeof comment.text === "string" &&
		MR_COMMENT_PATTERN.test(comment.text)
	);
}

export function inferMergeRequests(comments: JsonValue[]): JsonValue {
	const mergeRequests: JsonObject = {};

	for (const comment of comments) {
		if (!isJsonObject(comment) || typeof comment.text !== "string") {
			continue;
		}

		const match = MR_COMMENT_PATTERN.exec(comment.text);

		if (!match?.groups) {
			continue;
		}

		const { url, repo, iid, status } = match.groups;

		if (!url || !repo || !iid || !status) {
			continue;
		}

		mergeRequests[repo] = {
			id: Number(iid),
			status: status.toLowerCase(),
		};
	}

	return Object.keys(mergeRequests).length > 0 ? mergeRequests : null;
}
