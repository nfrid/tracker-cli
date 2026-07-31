import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { readDescriptionFile } from "../issues/create.ts";
import {
	buildUpdateRequest,
	normalizeUpdateIssueKey,
	type UpdateInput,
} from "../issues/update.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { Command } from "./types.ts";

export const updateCommand: Command = {
	name: "update",
	description: "Update a Yandex Tracker issue.",
	usage:
		"tracker-cli update <issue-key> [--summary <text>] [--description <text> | --description-file <path>] [--queue <key>] [--type <key>] [--priority <key>] [--assignee <login>] [--parent <issue-key>] [--sprint <key>] [--tag <tag>]... [--field <key=value|key:=json>]... [--unset <assignee|sprint>]... [--clear-tags] [--dry-run] [--json]",
	async run(args, context) {
		const parsed = parseUpdateArgs(args);
		const input: UpdateInput = {
			...parsed.input,
			...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
		};
		const built = buildUpdateRequest(parsed.issueKey, input);

		if (parsed.dryRun) {
			writeCommandOutput(context, built, parsed.json);
			return;
		}

		const resolved = resolveTrackerConfig({
			...context.config,
			cli: {
				...context.config?.cli,
				...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
			},
		});
		const config = validateTrackerConfig(resolved.config);
		const response = await new TrackerClient(config).updateIssue(
			normalizeUpdateIssueKey(parsed.issueKey),
			built.body,
		);
		writeCommandOutput(context, response, parsed.json);
	},
};

export type ParsedUpdate = {
	issueKey: string;
	input: UpdateInput;
	queue?: string;
	dryRun: boolean;
	json: boolean;
};

export function parseUpdateArgs(args: string[]): ParsedUpdate {
	if (!Array.isArray(args)) {
		throw invalidArgument("Update arguments must be an array.");
	}

	let issueKey: string | undefined;
	const input: UpdateInput = {};
	const tags: string[] = [];
	const fields: string[] = [];
	const unset: ("assignee" | "sprint")[] = [];
	let queue: string | undefined;
	let descriptionSpecified = false;
	let descriptionFile: string | undefined;
	let clearTagsCount = 0;
	let dryRun = false;
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (typeof arg !== "string") {
			throw invalidArgument("Update arguments must be strings.");
		}
		if (arg === "--dry-run") {
			dryRun = true;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--clear-tags") {
			clearTagsCount += 1;
			continue;
		}
		if (arg === "--tag" || arg === "--field" || arg === "--unset") {
			const value = args[++index];
			if (typeof value !== "string" || value.startsWith("--")) {
				throw missingValue(arg);
			}
			if (arg === "--tag") tags.push(value);
			else if (arg === "--field") fields.push(value);
			else addUnset(unset, value);
			continue;
		}
		if (arg.startsWith("--tag=")) {
			tags.push(arg.slice("--tag=".length));
			continue;
		}
		if (arg.startsWith("--field=")) {
			fields.push(arg.slice("--field=".length));
			continue;
		}
		if (arg.startsWith("--unset=")) {
			addUnset(unset, arg.slice("--unset=".length));
			continue;
		}

		const option = readOption(arg);
		if (option !== undefined) {
			const [name, inlineValue] = option;
			const value = inlineValue ?? args[++index];
			if (
				typeof value !== "string" ||
				(inlineValue === undefined && value.startsWith("--"))
			) {
				throw missingValue(`--${name}`);
			}
			switch (name) {
				case "summary":
					input.summary = value;
					break;
				case "description":
					input.description = value;
					descriptionSpecified = true;
					break;
				case "description-file":
					descriptionFile = value;
					break;
				case "queue":
					queue = value;
					break;
				case "type":
					input.type = value;
					break;
				case "priority":
					input.priority = value;
					break;
				case "assignee":
					input.assignee = value;
					break;
				case "parent":
					input.parent = value;
					break;
				case "sprint":
					input.sprint = value;
					break;
			}
			continue;
		}

		if (issueKey === undefined && !arg.startsWith("--")) {
			issueKey = arg;
			continue;
		}
		throw unexpectedArgument(arg);
	}

	if (issueKey === undefined) {
		throw new CliError(
			`Missing issue key. Usage: ${updateCommand.usage}`,
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (descriptionSpecified && descriptionFile !== undefined) {
		throw invalidArgument(
			"--description and --description-file cannot be used together.",
		);
	}
	if (descriptionFile !== undefined) {
		input.description = readDescriptionFile(descriptionFile);
	}
	if (tags.length > 0) input.tags = tags;
	if (fields.length > 0) input.fields = fields;
	if (unset.length > 0) input.unset = unset;
	if (clearTagsCount > 1) {
		throw invalidArgument("--clear-tags may be used only once.");
	}
	if (clearTagsCount === 1) input.clearTags = true;

	return { issueKey, input, queue, dryRun, json };
}

function addUnset(unset: ("assignee" | "sprint")[], value: string): void {
	if (value !== "assignee" && value !== "sprint") {
		throw invalidArgument("Unsupported unset field.");
	}
	if (unset.includes(value)) {
		throw invalidArgument("Each unset field may be used only once.");
	}
	unset.push(value);
}

function readOption(
	arg: string,
):
	| [
			(
				| "summary"
				| "description"
				| "description-file"
				| "queue"
				| "type"
				| "priority"
				| "assignee"
				| "parent"
				| "sprint"
			),
			string | undefined,
	  ]
	| undefined {
	const names = [
		"summary",
		"description",
		"description-file",
		"queue",
		"type",
		"priority",
		"assignee",
		"parent",
		"sprint",
	] as const;
	for (const name of names) {
		if (arg === `--${name}`) return [name, undefined];
		if (arg.startsWith(`--${name}=`)) {
			return [name, arg.slice(name.length + 3)];
		}
	}
	return undefined;
}

function missingValue(option: string): CliError {
	return new CliError(
		`Missing value for ${option}. Usage: ${updateCommand.usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}

function unexpectedArgument(arg: string): CliError {
	return new CliError(
		`Unexpected argument: ${arg}. Usage: ${updateCommand.usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
