import { readFileSync } from "node:fs";
import { type Command as CommanderCommand, Option } from "commander";
import { writeCommandOutput } from "../cli/output.ts";
import { addResourceOutputOptions } from "../cli/register.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import type {
	AddWorklogInput,
	EditWorklogInput,
	SearchWorklogsInput,
} from "../worklogs/index.ts";
import {
	addWorklog,
	buildAddWorklogRequest,
	buildDeleteWorklogRequest,
	buildEditWorklogRequest,
	buildListWorklogsRequest,
	buildSearchWorklogsRequest,
	deleteWorklog,
	editWorklog,
	listWorklogs,
	normalizeWorklogDuration,
	normalizeWorklogLimit,
	normalizeWorklogStart,
	searchWorklogs,
} from "../worklogs/index.ts";
import type { Command, CommandContext } from "./types.ts";

export const worklogsCommand: Command = {
	name: "worklogs",
	description: "List and manage v3 issue worklogs.",
	usage: "tracker-cli worklogs <list|search|add|edit|delete> ...",
	async run(args, context) {
		if (!Array.isArray(args) || args.length === 0) {
			throw unexpected("", worklogsCommand.usage);
		}
		const operation = args[0];
		if (operation === "list") return runList(args.slice(1), context);
		if (operation === "search") return runSearch(args.slice(1), context);
		if (operation === "add") return runAdd(args.slice(1), context);
		if (operation === "edit") return runEdit(args.slice(1), context);
		if (operation === "delete") return runDelete(args.slice(1), context);
		throw unexpected(String(operation), worklogsCommand.usage);
	},
};

export type ParsedWorklogsList = {
	issue: string;
	limit?: number;
	json: boolean;
};
export type ParsedWorklogsSearch = {
	input: SearchWorklogsInput;
	limit?: number;
	json: boolean;
};
export type ParsedWorklogsMutation = {
	issue: string;
	recordId?: string;
	input: AddWorklogInput | EditWorklogInput;
	dryRun: boolean;
	json: boolean;
};
export type ParsedWorklogsDelete = {
	issue: string;
	recordId: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};

export function registerWorklogsCommands(
	group: CommanderCommand,
	context: CommandContext,
): void {
	group.addOption(new Option("--json", "write a versioned JSON envelope"));
	group.action(() => {
		context.stdout.write(group.helpInformation());
	});

	const list = group
		.command("list <issue>")
		.description("List issue worklogs.");
	addWorklogOutputOptions(list);
	list
		.option(
			"--limit <n>",
			"maximum number of worklogs",
			uniqueOptionValue("--limit"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await worklogsCommand.run(
					[
						"list",
						issue,
						...(options.limit === undefined
							? []
							: [`--limit=${String(options.limit)}`]),
						...(hasJsonOption(command) ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const search = group.command("search").description("Search issue worklogs.");
	addWorklogOutputOptions(search);
	search
		.requiredOption(
			"--created-by <login>",
			"worklog author",
			uniqueOptionValue("--created-by"),
		)
		.option(
			"--from <time>",
			"inclusive creation time",
			uniqueOptionValue("--from"),
		)
		.option("--to <time>", "inclusive creation time", uniqueOptionValue("--to"))
		.option(
			"--limit <n>",
			"maximum number of worklogs",
			uniqueOptionValue("--limit"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (options: Record<string, unknown>, command: CommanderCommand) => {
				const args = ["search", "--created-by", String(options.createdBy)];
				for (const [name, key] of [
					["--from", "from"],
					["--to", "to"],
					["--limit", "limit"],
				] as const) {
					if (options[key] !== undefined) args.push(name, String(options[key]));
				}
				if (hasJsonOption(command)) args.push("--json");
				await worklogsCommand.run(args, context);
			},
		);

	const add = group.command("add <issue>").description("Add an issue worklog.");
	addWorklogOutputOptions(add);
	add
		.requiredOption(
			"--start <time>",
			"worklog start time",
			uniqueOptionValue("--start"),
		)
		.requiredOption(
			"--duration <ISO>",
			"worklog duration",
			uniqueOptionValue("--duration"),
		)
		.option(
			"--comment <text>",
			"worklog comment",
			uniqueOptionValue("--comment"),
		)
		.option(
			"--comment-file <path>",
			"read the comment as UTF-8",
			uniqueOptionValue("--comment-file"),
		)
		.option(
			"--dry-run",
			"print the request without contacting Tracker",
			uniqueBooleanOption("--dry-run"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await worklogsCommand.run(
					mutationCommanderArgs("add", issue, options, command),
					context,
				);
			},
		);

	const edit = group
		.command("edit <issue> <record-id>")
		.description("Edit an issue worklog.");
	addWorklogOutputOptions(edit);
	edit
		.requiredOption(
			"--duration <ISO>",
			"worklog duration",
			uniqueOptionValue("--duration"),
		)
		.option(
			"--comment <text>",
			"worklog comment",
			uniqueOptionValue("--comment"),
		)
		.option(
			"--comment-file <path>",
			"read the comment as UTF-8",
			uniqueOptionValue("--comment-file"),
		)
		.option(
			"--dry-run",
			"print the request without contacting Tracker",
			uniqueBooleanOption("--dry-run"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				recordId: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await worklogsCommand.run(
					mutationCommanderArgs("edit", issue, options, command, recordId),
					context,
				);
			},
		);

	const remove = group
		.command("delete <issue> <record-id>")
		.description("Delete an issue worklog.");
	addWorklogOutputOptions(remove);
	remove
		.option(
			"--confirm",
			"confirm the destructive delete",
			uniqueBooleanOption("--confirm"),
		)
		.option(
			"--dry-run",
			"print the request without contacting Tracker",
			uniqueBooleanOption("--dry-run"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				recordId: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await worklogsCommand.run(
					[
						"delete",
						issue,
						recordId,
						...(options.confirm ? ["--confirm"] : []),
						...(options.dryRun ? ["--dry-run"] : []),
						...(hasJsonOption(command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
}

export function parseWorklogsListArgs(args: string[]): ParsedWorklogsList {
	let issue: string | undefined;
	let limit: number | undefined;
	let json = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = requireString(args[index]);
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		const option = readValueOption(arg, ["limit"]);
		if (option) {
			if (limit !== undefined) throw duplicate(option[0]);
			const value =
				option[1] ?? requireOptionValue(args, ++index, `--${option[0]}`);
			limit = parseLimit(value);
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "worklogs list <issue> [options]");
		if (issue !== undefined)
			throw unexpected(arg, "worklogs list <issue> [options]");
		issue = arg;
	}
	if (issue === undefined)
		throw missing("issue", "worklogs list <issue> [options]");
	return { issue, limit, json };
}

export function parseWorklogsSearchArgs(args: string[]): ParsedWorklogsSearch {
	let createdBy: string | undefined;
	let from: string | undefined;
	let to: string | undefined;
	let limit: number | undefined;
	let json = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = requireString(args[index]);
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		const option = readValueOption(arg, ["created-by", "from", "to", "limit"]);
		if (option) {
			const value =
				option[1] ?? requireOptionValue(args, ++index, `--${option[0]}`);
			if (option[0] === "created-by") {
				if (createdBy !== undefined) throw duplicate("--created-by");
				createdBy = value;
			} else if (option[0] === "from") {
				if (from !== undefined) throw duplicate("--from");
				from = value;
			} else if (option[0] === "to") {
				if (to !== undefined) throw duplicate("--to");
				to = value;
			} else {
				if (limit !== undefined) throw duplicate("--limit");
				limit = parseLimit(value);
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "worklogs search --created-by LOGIN [options]");
		throw unexpected(arg, "worklogs search --created-by LOGIN [options]");
	}
	if (createdBy === undefined)
		throw missing(
			"--created-by",
			"worklogs search --created-by LOGIN [options]",
		);
	return {
		input: {
			createdBy,
			...(from === undefined ? {} : { from }),
			...(to === undefined ? {} : { to }),
		},
		limit,
		json,
	};
}

export function parseWorklogsAddArgs(args: string[]): ParsedWorklogsMutation {
	return parseMutationArgs(args, "add");
}
export function parseWorklogsEditArgs(args: string[]): ParsedWorklogsMutation {
	return parseMutationArgs(args, "edit");
}

export function parseWorklogsDeleteArgs(args: string[]): ParsedWorklogsDelete {
	let issue: string | undefined;
	let recordId: string | undefined;
	let confirm = false;
	let dryRun = false;
	let json = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = requireString(args[index]);
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--confirm") {
			if (confirm) throw duplicate("--confirm");
			confirm = true;
			continue;
		}
		if (arg === "--dry-run") {
			if (dryRun) throw duplicate("--dry-run");
			dryRun = true;
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		if (arg.startsWith("--"))
			throw unexpected(arg, "worklogs delete <issue> <record-id> [options]");
		if (issue === undefined) issue = arg;
		else if (recordId === undefined) recordId = arg;
		else throw unexpected(arg, "worklogs delete <issue> <record-id> [options]");
	}
	if (issue === undefined)
		throw missing("issue", "worklogs delete <issue> <record-id> [options]");
	if (recordId === undefined)
		throw missing("record-id", "worklogs delete <issue> <record-id> [options]");
	if (!confirm && !dryRun)
		throw new CliError(
			"--confirm is required for live worklog deletion.",
			1,
			"INVALID_ARGUMENT",
		);
	return { issue, recordId, confirm, dryRun, json };
}

async function runList(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseWorklogsListArgs(args);
	buildListWorklogsRequest(parsed.issue);
	const config = loadConfig(context);
	const result = await listWorklogs(parsed.issue, {
		config,
		limit: parsed.limit,
	});
	writeCommandOutput(context, result, parsed.json);
}

async function runSearch(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseWorklogsSearchArgs(args);
	buildSearchWorklogsRequest(parsed.input);
	const config = loadConfig(context);
	const result = await searchWorklogs(parsed.input, {
		config,
		limit: parsed.limit,
	});
	writeCommandOutput(context, result, parsed.json);
}

async function runAdd(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseWorklogsAddArgs(args);
	const built = buildAddWorklogRequest(
		parsed.issue,
		parsed.input as AddWorklogInput,
	);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const result = await addWorklog(
		parsed.issue,
		parsed.input as AddWorklogInput,
		{ config: loadConfig(context) },
	);
	writeCommandOutput(context, result, parsed.json);
}

async function runEdit(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseWorklogsEditArgs(args);
	const built = buildEditWorklogRequest(
		parsed.issue,
		parsed.recordId as string,
		parsed.input as EditWorklogInput,
	);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const result = await editWorklog(
		parsed.issue,
		parsed.recordId as string,
		parsed.input as EditWorklogInput,
		{ config: loadConfig(context) },
	);
	writeCommandOutput(context, result, parsed.json);
}

async function runDelete(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseWorklogsDeleteArgs(args);
	const built = buildDeleteWorklogRequest(parsed.issue, parsed.recordId);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	await deleteWorklog(parsed.issue, parsed.recordId, {
		config: loadConfig(context),
	});
	writeCommandOutput(context, null, parsed.json);
}

function parseMutationArgs(
	args: string[],
	operation: "add" | "edit",
): ParsedWorklogsMutation {
	let issue: string | undefined;
	let recordId: string | undefined;
	let start: string | undefined;
	let duration: string | undefined;
	let comment: string | undefined;
	let commentFile: string | undefined;
	let dryRun = false;
	let json = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = requireString(args[index]);
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--dry-run") {
			if (dryRun) throw duplicate("--dry-run");
			dryRun = true;
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		const option = readValueOption(arg, [
			"start",
			"duration",
			"comment",
			"comment-file",
		]);
		if (option) {
			const value =
				option[1] ?? requireOptionValue(args, ++index, `--${option[0]}`);
			if (option[0] === "start") {
				if (start !== undefined) throw duplicate("--start");
				start = value;
			} else if (option[0] === "duration") {
				if (duration !== undefined) throw duplicate("--duration");
				duration = value;
			} else if (option[0] === "comment") {
				if (comment !== undefined) throw duplicate("--comment");
				comment = value;
			} else {
				if (commentFile !== undefined) throw duplicate("--comment-file");
				commentFile = value;
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, `worklogs ${operation} ...`);
		if (issue === undefined) issue = arg;
		else if (operation === "edit" && recordId === undefined) recordId = arg;
		else throw unexpected(arg, `worklogs ${operation} ...`);
	}
	if (issue === undefined) throw missing("issue", `worklogs ${operation} ...`);
	if (operation === "edit" && recordId === undefined)
		throw missing("record-id", "worklogs edit <issue> <record-id> ...");
	if (operation === "add" && start === undefined)
		throw missing(
			"--start",
			"worklogs add <issue> --start TIME --duration ISO ...",
		);
	if (duration === undefined)
		throw missing("--duration", `worklogs ${operation} ...`);
	if (comment !== undefined && commentFile !== undefined)
		throw new CliError(
			"--comment and --comment-file cannot be used together.",
			1,
			"INVALID_ARGUMENT",
		);
	const resolvedComment =
		commentFile === undefined ? comment : readWorklogCommentFile(commentFile);
	const input: AddWorklogInput | EditWorklogInput = {
		...(operation === "add"
			? { start: normalizeWorklogStart(start as string) }
			: {}),
		duration: normalizeWorklogDuration(duration),
		...(resolvedComment === undefined ? {} : { comment: resolvedComment }),
	};
	return {
		issue,
		...(recordId === undefined ? {} : { recordId }),
		input,
		dryRun,
		json,
	};
}

function readWorklogCommentFile(path: string): string {
	try {
		return new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(readFileSync(path));
	} catch {
		throw new CliError(
			"Unable to read worklog comment file.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}

function mutationCommanderArgs(
	operation: "add" | "edit",
	issue: string,
	options: Record<string, unknown>,
	command: CommanderCommand,
	recordId?: string,
): string[] {
	const args = [
		operation,
		issue,
		...(recordId === undefined ? [] : [recordId]),
	];
	for (const key of ["start", "duration", "comment", "commentFile"] as const) {
		const option = key === "commentFile" ? "comment-file" : key;
		if (options[key] !== undefined)
			args.push(`--${option}=${String(options[key])}`);
	}
	if (options.dryRun) args.push("--dry-run");
	if (hasJsonOption(command)) args.push("--json");
	return args;
}

function loadConfig(context: CommandContext) {
	return validateTrackerConfig(resolveTrackerConfig(context.config).config);
}

function addWorklogOutputOptions(command: CommanderCommand): void {
	addResourceOutputOptions(command);
}
function hasJsonOption(command: CommanderCommand): boolean {
	for (
		let current: CommanderCommand | null = command;
		current;
		current = current.parent
	) {
		if (current.opts().json === true) return true;
	}
	return false;
}
function uniqueOptionValue(
	option: string,
): (value: string, previous?: string) => string {
	return (value, previous) => {
		if (previous !== undefined) throw duplicate(option);
		return value;
	};
}
function uniqueBooleanOption(
	option: string,
): (_value: string, previous?: boolean) => boolean {
	return (_value, previous = false) => {
		if (previous) throw duplicate(option);
		return true;
	};
}
function readValueOption(
	arg: string,
	names: readonly string[],
): [string, string | undefined] | undefined {
	for (const name of names) {
		if (arg === `--${name}`) return [name, undefined];
		if (arg.startsWith(`--${name}=`)) return [name, arg.slice(name.length + 3)];
	}
	return undefined;
}
function requireOptionValue(
	args: string[],
	index: number,
	option: string,
): string {
	const value = args[index];
	if (value === undefined || value.startsWith("--")) throw missingValue(option);
	return value;
}
function requireString(value: unknown): string {
	if (typeof value !== "string")
		throw new CliError(
			"Worklog arguments must be strings.",
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}
function parseLimit(value: string): number {
	if (!/^\d+$/.test(value))
		throw new CliError(
			"Worklog limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return normalizeWorklogLimit(Number(value));
}
function missing(name: string, usage: string): CliError {
	return new CliError(
		`Missing ${name}. Usage: ${usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}
function missingValue(option: string): CliError {
	return new CliError(`Missing value for ${option}.`, 1, "INVALID_ARGUMENT");
}
function duplicate(option: string): CliError {
	return new CliError(
		`${option} may be supplied only once.`,
		1,
		"INVALID_ARGUMENT",
	);
}
function unexpected(arg: string, usage: string): CliError {
	return new CliError(
		`Unexpected argument: ${arg}. Usage: ${usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}
