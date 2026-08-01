import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	countIssues,
	parseSearchSort,
	type SearchFields,
	type SearchInput,
	searchIssues,
} from "../issues/search.ts";
import type { Command } from "./types.ts";

export const searchCommand: Command = {
	name: "search",
	description: "Search Yandex Tracker issues.",
	usage:
		"tracker-cli search [--query <tql>] [--queue <queue>] [--assignee <value>] [--status <value>] [--sprint <value>] [--closed] [--sort <field:asc|desc,...>] [--fields <field,...>|all] [--limit <n>] [--count] [--json]",
	async run(args, context) {
		const parsed = parseSearchArgs(args);
		const resolved = resolveTrackerConfig({
			...context.config,
			cli: {
				...context.config?.cli,
				...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
			},
		});
		const config = validateTrackerConfig(resolved.config);
		const input: SearchInput = {
			...parsed.input,
			...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
		};
		const data = parsed.count
			? await countIssues(input, { config })
			: await searchIssues(input, { config });
		writeCommandOutput(context, data, parsed.json);
	},
};

type ParsedSearch = {
	input: SearchInput;
	count: boolean;
	json: boolean;
	queue?: string;
};

export function parseSearchArgs(args: string[]): ParsedSearch {
	const input: SearchInput = {};
	let count = false;
	let json = false;
	let queue: string | undefined;
	let fieldsSpecified = false;
	let sortSpecified = false;
	let limitSpecified = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) break;
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--count") {
			count = true;
			continue;
		}
		if (arg === "--closed") {
			input.closed = true;
			continue;
		}

		const option = readOption(arg);
		if (option === undefined) {
			throw unexpectedArgument(arg);
		}
		const [name, inlineValue] = option;
		const value = inlineValue ?? args[++index];
		if (value === undefined || value.startsWith("--")) {
			throw new CliError(
				`Missing value for --${name}. Usage: ${searchCommand.usage}`,
			);
		}

		switch (name) {
			case "query":
				input.query = value;
				break;
			case "queue":
				queue = value;
				break;
			case "assignee":
				input.assignee = value;
				break;
			case "status":
				input.status = value;
				break;
			case "sprint":
				input.sprint = value;
				break;
			case "sort":
				input.sort = parseSearchSort(value);
				sortSpecified = true;
				break;
			case "fields":
				input.fields = parseFields(value);
				fieldsSpecified = true;
				break;
			case "limit":
				input.limit = parseLimit(value);
				limitSpecified = true;
				break;
			default:
				throw unexpectedArgument(arg);
		}
	}

	if (input.query !== undefined && hasStructuredOptions(input, queue)) {
		throw new CliError(
			"Raw query cannot be combined with structured filters.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (count && (fieldsSpecified || sortSpecified || limitSpecified)) {
		throw new CliError(
			"Count does not support fields, sort, or limit.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return { input, count, json, queue };
}

function readOption(arg: string): [string, string | undefined] | undefined {
	const names = [
		"query",
		"queue",
		"assignee",
		"status",
		"sprint",
		"sort",
		"fields",
		"limit",
	];
	for (const name of names) {
		if (arg === `--${name}`) return [name, undefined];
		if (arg.startsWith(`--${name}=`)) return [name, arg.slice(name.length + 3)];
	}
	return undefined;
}

function parseFields(value: string): SearchFields {
	const trimmed = value.trim();
	if (trimmed === "all") return "all";
	const fields = trimmed.split(",").map((field) => field.trim());
	if (fields.some((field) => field.length === 0)) {
		throw new CliError("Fields must include at least one field name or 'all'.");
	}
	if (fields.includes("all")) {
		throw new CliError("Fields value 'all' must be used alone.");
	}
	return fields;
}

function parseLimit(value: string): number {
	if (!/^\d+$/.test(value.trim())) {
		throw new CliError(
			"Limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	const limit = Number(value.trim());
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
		throw new CliError(
			"Limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return limit;
}

function hasStructuredOptions(
	input: SearchInput,
	queue: string | undefined,
): boolean {
	return (
		queue !== undefined ||
		input.assignee !== undefined ||
		input.status !== undefined ||
		input.sprint !== undefined ||
		input.closed !== undefined ||
		input.sort !== undefined
	);
}

function unexpectedArgument(arg: string): CliError {
	return new CliError(
		`Unexpected argument: ${arg}. Usage: ${searchCommand.usage}`,
	);
}
