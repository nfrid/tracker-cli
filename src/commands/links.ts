import { type Command as CommanderCommand, Option } from "commander";
import { writeCommandOutput } from "../cli/output.ts";
import { addResourceOutputOptions } from "../cli/register.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import type {
	AddIssueLinkInput,
	IssueLinkRelationship,
} from "../links/index.ts";
import {
	addIssueLink,
	buildAddIssueLinkRequest,
	buildDeleteIssueLinkRequest,
	buildListIssueLinksRequest,
	deleteIssueLink,
	listIssueLinks,
	normalizeIssueLinkLimit,
	normalizeIssueLinkRelationship,
} from "../links/index.ts";
import type { Command, CommandContext } from "./types.ts";

const VALUE_OPTIONS = new Set([
	"--format",
	"--limit",
	"--relationship",
	"--linked-issue",
]);

export const linksCommand: Command = {
	name: "links",
	description: "List and manage v3 issue links.",
	usage: "tracker-cli links <list|add|delete> ...",
	async run(args, context) {
		if (!Array.isArray(args) || args.length === 0)
			throw unexpected("", linksCommand.usage);
		const operation = args[0];
		if (operation === "list") return runList(args.slice(1), context);
		if (operation === "add") return runAdd(args.slice(1), context);
		if (operation === "delete") return runDelete(args.slice(1), context);
		throw unexpected(String(operation), linksCommand.usage);
	},
};

export type ParsedLinksList = { issue: string; limit?: number; json: boolean };
export type ParsedLinksAdd = {
	issue: string;
	input: AddIssueLinkInput;
	dryRun: boolean;
	json: boolean;
};
export type ParsedLinksDelete = {
	issue: string;
	linkId: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};

export function registerLinksCommands(
	group: CommanderCommand,
	context: CommandContext,
): void {
	group.addOption(new Option("--json", "write a versioned JSON envelope"));
	group.action(() => {
		context.stdout.write(group.helpInformation());
	});

	const list = group.command("list <issue>").description("List issue links.");
	addLinkOutputOptions(list);
	list.option(
		"--limit <n>",
		"maximum number of issue links",
		uniqueOptionValue("--limit"),
	);
	list.option("--json", "write a versioned JSON envelope");
	list.action(
		async (
			issue: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await linksCommand.run(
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

	const add = group.command("add <issue>").description("Add an issue link.");
	addLinkOutputOptions(add);
	add.requiredOption(
		"--relationship <type>",
		"official link relationship",
		uniqueOptionValue("--relationship"),
	);
	add.requiredOption(
		"--linked-issue <issue>",
		"linked issue identifier",
		uniqueOptionValue("--linked-issue"),
	);
	add.option(
		"--dry-run",
		"print the request without contacting Tracker",
		uniqueBooleanOption("--dry-run"),
	);
	add.option("--json", "write a versioned JSON envelope");
	add.action(
		async (
			issue: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await linksCommand.run(
				[
					"add",
					issue,
					`--relationship=${String(options.relationship)}`,
					`--linked-issue=${String(options.linkedIssue)}`,
					...(options.dryRun ? ["--dry-run"] : []),
					...(hasJsonOption(command) ? ["--json"] : []),
				],
				context,
			);
		},
	);

	const remove = group
		.command("delete <issue> <link-id>")
		.description("Delete an issue link.");
	addLinkOutputOptions(remove);
	remove.option(
		"--confirm",
		"confirm the destructive delete",
		uniqueBooleanOption("--confirm"),
	);
	remove.option(
		"--dry-run",
		"print the request without contacting Tracker",
		uniqueBooleanOption("--dry-run"),
	);
	remove.option("--json", "write a versioned JSON envelope");
	remove.action(
		async (
			issue: string,
			linkId: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await linksCommand.run(
				[
					"delete",
					issue,
					linkId,
					...(options.confirm ? ["--confirm"] : []),
					...(options.dryRun ? ["--dry-run"] : []),
					...(hasJsonOption(command) ? ["--json"] : []),
				],
				context,
			);
		},
	);
}

/** Validate link mutations and identifiers without resolving configuration. */
export function validateLinksCliArgs(args: string[]): void {
	const commandIndex = findLinksCommandIndex(args);
	if (commandIndex === undefined) return;
	const operationIndex = findOperationIndex(args, commandIndex + 1);
	if (operationIndex === undefined) return;
	const operation = args[operationIndex];
	const tail = args.slice(operationIndex + 1);
	if (operation === "list") {
		const parsed = parseLinksListArgs(tail);
		buildListIssueLinksRequest(parsed.issue);
		return;
	}
	if (operation === "add") {
		const parsed = parseLinksAddArgs(tail);
		buildAddIssueLinkRequest(parsed.issue, parsed.input);
		return;
	}
	if (operation === "delete") {
		const parsed = parseLinksDeleteArgs(tail);
		buildDeleteIssueLinkRequest(parsed.issue, parsed.linkId);
	}
}

export function parseLinksListArgs(args: string[]): ParsedLinksList {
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
			if (limit !== undefined) throw duplicate("--limit");
			limit = parseLimit(
				option[1] ?? requireOptionValue(args, ++index, "--limit"),
			);
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "links list <issue> [options]");
		if (issue !== undefined)
			throw unexpected(arg, "links list <issue> [options]");
		issue = arg;
	}
	if (issue === undefined)
		throw missing("issue", "links list <issue> [options]");
	return { issue, limit, json };
}

export function parseLinksAddArgs(args: string[]): ParsedLinksAdd {
	let issue: string | undefined;
	let relationship: IssueLinkRelationship | undefined;
	let linkedIssue: string | undefined;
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
		const option = readValueOption(arg, ["relationship", "linked-issue"]);
		if (option) {
			const value =
				option[1] ?? requireOptionValue(args, ++index, `--${option[0]}`);
			if (option[0] === "relationship") {
				if (relationship !== undefined) throw duplicate("--relationship");
				relationship = normalizeIssueLinkRelationship(value);
			} else {
				if (linkedIssue !== undefined) throw duplicate("--linked-issue");
				linkedIssue = value;
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(
				arg,
				"links add <issue> --relationship TYPE --linked-issue ISSUE [options]",
			);
		if (issue !== undefined)
			throw unexpected(
				arg,
				"links add <issue> --relationship TYPE --linked-issue ISSUE [options]",
			);
		issue = arg;
	}
	if (issue === undefined)
		throw missing(
			"issue",
			"links add <issue> --relationship TYPE --linked-issue ISSUE [options]",
		);
	if (relationship === undefined)
		throw missing(
			"--relationship",
			"links add <issue> --relationship TYPE --linked-issue ISSUE [options]",
		);
	if (linkedIssue === undefined)
		throw missing(
			"--linked-issue",
			"links add <issue> --relationship TYPE --linked-issue ISSUE [options]",
		);
	return { issue, input: { relationship, issue: linkedIssue }, dryRun, json };
}

export function parseLinksDeleteArgs(args: string[]): ParsedLinksDelete {
	let issue: string | undefined;
	let linkId: string | undefined;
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
			throw unexpected(arg, "links delete <issue> <link-id> [options]");
		if (issue === undefined) issue = arg;
		else if (linkId === undefined) linkId = arg;
		else throw unexpected(arg, "links delete <issue> <link-id> [options]");
	}
	if (issue === undefined)
		throw missing("issue", "links delete <issue> <link-id> [options]");
	if (linkId === undefined)
		throw missing("link-id", "links delete <issue> <link-id> [options]");
	if (!confirm && !dryRun)
		throw new CliError(
			"--confirm is required for live issue link deletion.",
			1,
			"INVALID_ARGUMENT",
		);
	return { issue, linkId, confirm, dryRun, json };
}

async function runList(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseLinksListArgs(args);
	buildListIssueLinksRequest(parsed.issue);
	const result = await listIssueLinks(parsed.issue, {
		config: loadConfig(context),
		limit: parsed.limit,
	});
	writeCommandOutput(context, result, parsed.json);
}
async function runAdd(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseLinksAddArgs(args);
	const built = buildAddIssueLinkRequest(parsed.issue, parsed.input);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const result = await addIssueLink(parsed.issue, parsed.input, {
		config: loadConfig(context),
	});
	writeCommandOutput(context, result, parsed.json);
}
async function runDelete(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseLinksDeleteArgs(args);
	const built = buildDeleteIssueLinkRequest(parsed.issue, parsed.linkId);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	await deleteIssueLink(parsed.issue, parsed.linkId, {
		config: loadConfig(context),
	});
	writeCommandOutput(context, null, parsed.json);
}
function loadConfig(context: CommandContext) {
	return validateTrackerConfig(resolveTrackerConfig(context.config).config);
}
function findLinksCommandIndex(args: string[]): number | undefined {
	const values = new Set([
		"--format",
		"--queue",
		"--board-id",
		"--status-map",
		"--fields",
		"-f",
		"--dir",
		"--query",
		"--assignee",
		"--status",
		"--sprint",
		"--sort",
		"--limit",
		"--summary",
		"--description",
		"--description-file",
		"--type",
		"--priority",
		"--parent",
		"--tag",
		"--field",
		"--unset",
		"--resolution",
		"--expand",
		"--id",
		"--text",
		"--text-file",
		"--markup-type",
		"--attachment-id",
		"--created-by",
		"--from",
		"--to",
		"--start",
		"--duration",
		"--comment",
		"--comment-file",
		"--relationship",
		"--linked-issue",
	]);
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (values.has(arg)) {
			index += 1;
			continue;
		}
		if ([...values].some((value) => arg.startsWith(`${value}=`))) continue;
		if (arg === "links") return index;
		if (!arg.startsWith("-")) return undefined;
	}
	return undefined;
}

function findOperationIndex(args: string[], start: number): number | undefined {
	for (let index = start; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if ([...VALUE_OPTIONS].some((value) => arg.startsWith(`${value}=`)))
			continue;
		if (arg.startsWith("--")) continue;
		return index;
	}
	return undefined;
}
function addLinkOutputOptions(command: CommanderCommand): void {
	addResourceOutputOptions(command);
}
function hasJsonOption(command: CommanderCommand): boolean {
	for (
		let current: CommanderCommand | null = command;
		current;
		current = current.parent
	)
		if (current.opts().json === true) return true;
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
			"Issue link arguments must be strings.",
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}
function parseLimit(value: string): number {
	if (!/^\d+$/.test(value.trim()))
		throw new CliError(
			"Issue link limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return normalizeIssueLinkLimit(Number(value));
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
