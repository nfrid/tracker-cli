import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	buildCreateRequest,
	type CreateInput,
	readDescriptionFile,
} from "../issues/create.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { Command } from "./types.ts";

export const createCommand: Command = {
	name: "create",
	description: "Create a Yandex Tracker issue.",
	usage:
		"tracker-cli create [--summary <text>] [--description <text> | --description-file <path>] [--queue <key>] [--type <key>] [--priority <key>] [--assignee <login>] [--parent <issue-key>] [--sprint <key>] [--tag <tag>]... [--field <key=value|key:=json>]... [--dry-run] [--json]",
	async run(args, context) {
		const parsed = parseCreateArgs(args);
		const input: CreateInput = {
			...parsed.input,
			...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
		};
		let resolved: ReturnType<typeof resolveTrackerConfig> | undefined;
		let built: ReturnType<typeof buildCreateRequest>;
		try {
			// Building without a fallback is the canonical completeness test: it
			// also understands generic queue fields and their collisions.
			built = buildCreateRequest(input);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "CONFIG_ERROR")
				throw error;
			resolved = resolveTrackerConfig({
				...context.config,
				cli: {
					...context.config?.cli,
					...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
				},
			});
			built = buildCreateRequest(input, {
				defaultQueue: resolved.config.queue,
			});
		}

		if (parsed.dryRun) {
			writeCommandOutput(context, built, parsed.json);
			return;
		}

		const config = validateTrackerConfig(
			resolved?.config ?? resolveTrackerConfig(context.config).config,
		);
		// Use the already-built body so live execution and dry-run share the exact
		// request shape. TrackerClient.createIssue deliberately does not retry.
		const response = await new TrackerClient(config).createIssue(built.body);
		writeCommandOutput(context, response, parsed.json);
	},
};

type ParsedCreate = {
	input: CreateInput;
	queue?: string;
	dryRun: boolean;
	json: boolean;
};

export function parseCreateArgs(args: string[]): ParsedCreate {
	const input: CreateInput = {};
	const tags: string[] = [];
	const fields: string[] = [];
	let queue: string | undefined;
	let descriptionSpecified = false;
	let descriptionFile: string | undefined;
	let dryRun = false;
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) break;
		if (arg === "--dry-run") {
			dryRun = true;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--tag" || arg === "--field") {
			const value = args[++index];
			if (value === undefined || value.startsWith("--")) {
				throw missingValue(arg);
			}
			if (arg === "--tag") tags.push(value);
			else fields.push(value);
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

		const option = readOption(arg);
		if (option === undefined) {
			throw new CliError(
				`Unexpected argument: ${arg}. Usage: ${createCommand.usage}`,
				1,
				"INVALID_ARGUMENT",
			);
		}
		const [name, inlineValue] = option;
		const value = inlineValue ?? args[++index];
		if (
			value === undefined ||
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
			default:
				throw new CliError(
					`Unexpected argument: ${arg}. Usage: ${createCommand.usage}`,
					1,
					"INVALID_ARGUMENT",
				);
		}
	}

	if (descriptionSpecified && descriptionFile !== undefined) {
		throw new CliError(
			"--description and --description-file cannot be used together.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (descriptionFile !== undefined) {
		input.description = readDescriptionFile(descriptionFile);
	}
	if (tags.length > 0) input.tags = tags;
	if (fields.length > 0) input.fields = fields;
	return { input, queue, dryRun, json };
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
		`Missing value for ${option}. Usage: ${createCommand.usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}
