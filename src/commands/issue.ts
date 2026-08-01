import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { formatIssue } from "../issues/format.ts";
import { getIssue } from "../issues/get-issue.ts";
import type { IssueFields } from "../issues/types.ts";
import type { Command } from "./types.ts";

const DEFAULT_FIELDS = [
	"summary",
	"description",
	"comments",
	"mergeRequests",
] as const;

export const issueCommand: Command = {
	name: "issue",
	description: "Fetch a Yandex Tracker issue.",
	usage:
		"tracker-cli issue <issue-key> [-f summary,description,comments,mergeRequests|all] [--raw] [--json]",
	async run(args, context) {
		const { issueKey, fields, raw, json } = parseIssueArgs(args);
		const config = validateTrackerConfig(
			resolveTrackerConfig(context.config).config,
		);
		const issue = await getIssue(issueKey, { fields, config });
		const outputIssue = raw ? issue : formatIssue(issue);

		writeCommandOutput(context, outputIssue, json);
	},
};

export function parseIssueArgs(args: string[]): {
	issueKey: string;
	fields: IssueFields;
	raw: boolean;
	json: boolean;
} {
	let issueKey: string | undefined;
	let fields: IssueFields = [...DEFAULT_FIELDS];
	let raw = false;
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];

		if (arg === undefined) {
			break;
		}

		if (arg === "-f" || arg === "--fields") {
			const value = args[index + 1];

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

		if (arg === "--json") {
			json = true;
			continue;
		}

		if (issueKey === undefined) {
			issueKey = arg;
			continue;
		}

		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${issueCommand.usage}`,
		);
	}

	if (!issueKey) {
		throw new CliError(`Missing issue key. Usage: ${issueCommand.usage}`);
	}

	return { issueKey, fields, raw, json };
}

function parseFields(value: string): IssueFields {
	if (value === "all") {
		return "all";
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
