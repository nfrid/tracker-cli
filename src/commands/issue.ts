import { getTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";
import type { Command } from "./types.ts";

const DEFAULT_FIELDS = [
	"summary",
	"description",
	"comments",
	"mergeRequests",
] as const;
const ALL_FIELDS = "all";
const DERIVED_MERGE_REQUESTS_FIELD = "mergeRequests";

const MR_COMMENT_PATTERN =
	/Merge request \(\((?<url>\S+) (?<repo>[^/)]+)\/(?<iid>\d+)\)\).*?\*\*!!\([^)]+\)(?<status>OPENED|CLOSED|MERGED)!!\*\*/;

type IssueFields = string[] | typeof ALL_FIELDS;

export const issueCommand: Command = {
	name: "issue",
	description: "Fetch a Yandex Tracker issue.",
	usage:
		"tracker-cli issue <issue-key> [-f summary,description,comments,mergeRequests|all] [--raw]",
	async run(args, context) {
		const { issueKey, fields, raw } = parseIssueArgs(args);
		const tracker = new TrackerClient(getTrackerConfig());
		const issue = await getFilteredIssue(tracker, issueKey, fields);
		const outputIssue = raw ? issue : formatIssue(issue);

		context.stdout.write(`${JSON.stringify(outputIssue, null, 2)}\n`);
	},
};

function parseIssueArgs(args: string[]): {
	issueKey: string;
	fields: IssueFields;
	raw: boolean;
} {
	const issueKey = args[0];

	if (!issueKey) {
		throw new CliError(`Missing issue key. Usage: ${issueCommand.usage}`);
	}

	let fields: IssueFields = [...DEFAULT_FIELDS];
	let raw = false;
	const remainingArgs = args.slice(1);

	for (let index = 0; index < remainingArgs.length; index += 1) {
		const arg = remainingArgs[index];

		if (arg === undefined) {
			break;
		}

		if (arg === "-f" || arg === "--fields") {
			const value = remainingArgs[index + 1];

			if (!value) {
				throw new CliError(
					`Missing value for ${arg}. Usage: ${issueCommand.usage}`,
				);
			}

			fields = parseFields(value);
			index += 1;
			continue;
		}

		if (arg.startsWith("--fields=")) {
			fields = parseFields(arg.slice("--fields=".length));
			continue;
		}

		if (arg === "--raw") {
			raw = true;
			continue;
		}

		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${issueCommand.usage}`,
		);
	}

	return { issueKey, fields, raw };
}

function parseFields(value: string): IssueFields {
	if (value === ALL_FIELDS) {
		return ALL_FIELDS;
	}

	const fields = value
		.split(",")
		.map((field) => field.trim())
		.filter(Boolean);

	if (fields.length === 0) {
		throw new CliError("Fields must include at least one field name or 'all'.");
	}

	return fields;
}

async function getFilteredIssue(
	tracker: TrackerClient,
	issueKey: string,
	fields: IssueFields,
): Promise<JsonObject> {
	if (fields === ALL_FIELDS) {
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

function filterVisibleComments(comments: JsonValue[]): JsonValue[] {
	return comments.filter((comment) => !isMergeRequestComment(comment));
}

function isMergeRequestComment(comment: JsonValue): boolean {
	return (
		isJsonObject(comment) &&
		typeof comment.text === "string" &&
		MR_COMMENT_PATTERN.test(comment.text)
	);
}

function inferMergeRequests(comments: JsonValue[]): JsonValue {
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

function formatIssue(issue: JsonObject): JsonValue {
	return formatObject(issue, undefined);
}

function formatValue(
	value: JsonValue,
	fieldName: string | undefined,
): JsonValue {
	if (Array.isArray(value)) {
		return value.map((item) => formatValue(item, fieldName));
	}

	if (isJsonObject(value)) {
		if (isUserReference(value)) {
			return value.display;
		}

		return formatObject(value, fieldName);
	}

	return value;
}

function formatObject(
	object: JsonObject,
	fieldName: string | undefined,
): JsonValue {
	if (fieldName === "comments") {
		return pickObjectFields(object, [
			"id",
			"text",
			"createdBy",
			"createdAt",
			"updatedAt",
		]);
	}

	if (fieldName === "checklistItems") {
		return pickObjectFields(object, ["text", "checked"]);
	}

	if (isTrackerReference(object)) {
		return object.display;
	}

	const formatted: JsonObject = {};

	for (const [key, value] of Object.entries(object)) {
		if (shouldDropField(key)) {
			continue;
		}

		formatted[key] = formatValue(value, key);
	}

	return formatted;
}

function pickObjectFields(object: JsonObject, fields: string[]): JsonObject {
	const picked: JsonObject = {};

	for (const field of fields) {
		const value = object[field];

		if (value !== undefined) {
			picked[field] = formatValue(value, field);
		}
	}

	return picked;
}

function isTrackerReference(
	object: JsonObject,
): object is JsonObject & { display: string } {
	return typeof object.display === "string";
}

function isUserReference(
	object: JsonObject,
): object is JsonObject & { display: string } {
	return (
		typeof object.display === "string" &&
		("cloudUid" in object || "passportUid" in object)
	);
}

function shouldDropField(fieldName: string): boolean {
	return ["self", "cloudUid", "passportUid", "textHtml"].includes(fieldName);
}

function isJsonObject(value: JsonValue): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
