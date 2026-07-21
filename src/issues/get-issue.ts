import { getTrackerConfig } from "../config.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import { loadIssueFields } from "./fields.ts";
import {
	ALL_ISSUE_FIELDS,
	DEFAULT_ISSUE_FIELDS,
	type GetIssueOptions,
} from "./types.ts";

export async function getIssue(
	issueKey: string,
	options: GetIssueOptions = {},
): Promise<JsonObject> {
	const fields = options.fields ?? [...DEFAULT_ISSUE_FIELDS];
	const tracker = new TrackerClient(options.config ?? getTrackerConfig());

	return loadIssueFields(tracker, issueKey, fields);
}

export { ALL_ISSUE_FIELDS, DEFAULT_ISSUE_FIELDS };
export type { GetIssueOptions, IssueFields } from "./types.ts";
