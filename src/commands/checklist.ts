import { readFileSync } from "node:fs";
import { type Command as CommanderCommand, Option } from "commander";
import type {
	ChecklistItem,
	ChecklistItemInput,
	EditChecklistItemInput,
} from "../checklists/index.ts";
import {
	addChecklistItem,
	buildAddChecklistItemRequest,
	buildClearChecklistRequest,
	buildDeleteChecklistItemRequest,
	buildEditChecklistPlan,
	buildListChecklistItemsRequest,
	clearChecklist,
	deleteChecklistItem,
	editChecklistItem,
	listChecklistItems,
} from "../checklists/index.ts";
import { normalizeChecklistLimit } from "../checklists/requests.ts";
import { writeCommandOutput } from "../cli/output.ts";
import { addResourceOutputOptions } from "../cli/register.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import type { Command, CommandContext } from "./types.ts";

export const checklistCommand: Command = {
	name: "checklist",
	description: "List and manage v3 issue checklist items.",
	usage: "tracker-cli checklist <list|add|edit|delete|clear> ...",
	async run(args, context) {
		if (!Array.isArray(args) || args.length === 0)
			throw unexpected("", checklistCommand.usage);
		const operation = args[0];
		if (operation === "list") return runList(args.slice(1), context);
		if (operation === "add") return runAdd(args.slice(1), context);
		if (operation === "edit") return runEdit(args.slice(1), context);
		if (operation === "delete") return runDelete(args.slice(1), context);
		if (operation === "clear") return runClear(args.slice(1), context);
		throw unexpected(String(operation), checklistCommand.usage);
	},
};

export type ParsedChecklistList = {
	issue: string;
	limit?: number;
	json: boolean;
};
export type ParsedChecklistMutation = {
	issue: string;
	itemId?: string;
	input: ChecklistItemInput | EditChecklistItemInput;
	dryRun: boolean;
	json: boolean;
};
export type ParsedChecklistDelete = {
	issue: string;
	itemId: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};
export type ParsedChecklistClear = {
	issue: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};

export function registerChecklistCommands(
	group: CommanderCommand,
	context: CommandContext,
): void {
	group.addOption(new Option("--json", "write a versioned JSON envelope"));
	group.action(() => {
		context.stdout.write(group.helpInformation());
	});

	const list = group
		.command("list <issue>")
		.description("List issue checklist items.");
	addCommandOutputOptions(list);
	list.option(
		"--limit <n>",
		"maximum number of checklist items",
		uniqueValue("--limit"),
	);
	list.option("--json", "write a versioned JSON envelope");
	list.action(
		async (
			issue: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await checklistCommand.run(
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

	const add = group
		.command("add <issue>")
		.description("Add an issue checklist item.");
	addCommandOutputOptions(add);
	add.option("--text <text>", "checklist item text", uniqueValue("--text"));
	add.option(
		"--text-file <path>",
		"read checklist item text as strict UTF-8",
		uniqueValue("--text-file"),
	);
	add.option("--checked", "mark the item checked", uniqueBoolean("--checked"));
	add.option(
		"--unchecked",
		"mark the item unchecked",
		uniqueBoolean("--unchecked"),
	);
	add.option("--assignee <user>", "assignee", uniqueValue("--assignee"));
	add.option(
		"--deadline <time>",
		"deadline datetime",
		uniqueValue("--deadline"),
	);
	add.option(
		"--deadline-type <date|quarter>",
		"deadline type",
		uniqueValue("--deadline-type"),
	);
	add.option(
		"--dry-run",
		"print the request without contacting Tracker",
		uniqueBoolean("--dry-run"),
	);
	add.option("--json", "write a versioned JSON envelope");
	add.action(
		async (
			issue: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await checklistCommand.run(
				mutationCommanderArgs("add", issue, options, command),
				context,
			);
		},
	);

	const edit = group
		.command("edit <issue> <item-id>")
		.description("Edit an issue checklist item.");
	addCommandOutputOptions(edit);
	addMutationOptions(edit);
	edit.option("--json", "write a versioned JSON envelope");
	edit.action(
		async (
			issue: string,
			itemId: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await checklistCommand.run(
				mutationCommanderArgs("edit", issue, options, command, itemId),
				context,
			);
		},
	);

	const remove = group
		.command("delete <issue> <item-id>")
		.description("Delete an issue checklist item.");
	addCommandOutputOptions(remove);
	addConfirmOptions(remove);
	remove.option("--json", "write a versioned JSON envelope");
	remove.action(
		async (
			issue: string,
			itemId: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await checklistCommand.run(
				[
					"delete",
					issue,
					itemId,
					...(options.confirm ? ["--confirm"] : []),
					...(options.dryRun ? ["--dry-run"] : []),
					...(hasJsonOption(command) ? ["--json"] : []),
				],
				context,
			);
		},
	);

	const clear = group
		.command("clear <issue>")
		.description("Delete all issue checklist items.");
	addCommandOutputOptions(clear);
	addConfirmOptions(clear);
	clear.option("--json", "write a versioned JSON envelope");
	clear.action(
		async (
			issue: string,
			options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await checklistCommand.run(
				[
					"clear",
					issue,
					...(options.confirm ? ["--confirm"] : []),
					...(options.dryRun ? ["--dry-run"] : []),
					...(hasJsonOption(command) ? ["--json"] : []),
				],
				context,
			);
		},
	);
}

export function validateChecklistCliArgs(args: string[]): void {
	const commandIndex = findChecklistCommandIndex(args);
	if (commandIndex === undefined) return;
	const rest = args.slice(commandIndex + 1);
	const located = findChecklistOperation(rest);
	if (located === undefined) return;
	const [operation, opIndex] = located;
	const operationArgs = rest.slice(opIndex + 1);
	if (operation === "list") {
		const parsed = parseChecklistListArgs(operationArgs);
		buildListChecklistItemsRequest(parsed.issue);
		return;
	}
	if (operation === "add") {
		const parsed = parseChecklistMutationArgs(operationArgs, "add");
		buildAddChecklistItemRequest(
			parsed.issue,
			parsed.input as ChecklistItemInput,
		);
		return;
	}
	if (operation === "edit") {
		const parsed = parseChecklistMutationArgs(operationArgs, "edit");
		buildEditChecklistPlan(parsed.issue, parsed.itemId as string, parsed.input);
		return;
	}
	if (operation === "delete") {
		const parsed = parseChecklistDeleteArgs(operationArgs);
		buildDeleteChecklistItemRequest(parsed.issue, parsed.itemId);
		if (!parsed.confirm && !parsed.dryRun) throw liveConfirm("deletion");
		return;
	}
	if (operation === "clear") {
		const parsed = parseChecklistClearArgs(operationArgs);
		buildClearChecklistRequest(parsed.issue);
		if (!parsed.confirm && !parsed.dryRun) throw liveConfirm("clear");
	}
}

export function parseChecklistListArgs(args: string[]): ParsedChecklistList {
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
			requireValue(args, index, "--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		const option = readOption(arg, ["limit"]);
		if (option) {
			const value = option[1] ?? requireValue(args, ++index, "--limit");
			if (limit !== undefined) throw duplicate("--limit");
			limit = normalizeCliLimit(value);
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "checklist list <issue> [options]");
		if (issue !== undefined)
			throw unexpected(arg, "checklist list <issue> [options]");
		issue = arg;
	}
	if (issue === undefined)
		throw missing("issue", "checklist list <issue> [options]");
	return { issue, limit, json };
}

export function parseChecklistMutationArgs(
	args: string[],
	operation: "add" | "edit",
): ParsedChecklistMutation {
	let issue: string | undefined;
	let itemId: string | undefined;
	let text: string | undefined;
	let textFile: string | undefined;
	let checked: boolean | undefined;
	let assignee: string | undefined;
	let deadline: string | undefined;
	let deadlineType: string | undefined;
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
		if (arg === "--checked" || arg === "--unchecked") {
			if (checked !== undefined)
				throw new CliError(
					"--checked and --unchecked are mutually exclusive.",
					1,
					"INVALID_ARGUMENT",
				);
			checked = arg === "--checked";
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			requireValue(args, index, "--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		const option = readOption(arg, [
			"text",
			"text-file",
			"assignee",
			"deadline",
			"deadline-type",
		]);
		if (option) {
			const [name, inline] = option;
			const value = inline ?? requireValue(args, ++index, `--${name}`);
			if (name === "text") {
				if (text !== undefined) throw duplicate("--text");
				text = value;
			} else if (name === "text-file") {
				if (textFile !== undefined) throw duplicate("--text-file");
				textFile = value;
			} else if (name === "assignee") {
				if (assignee !== undefined) throw duplicate("--assignee");
				assignee = value;
			} else if (name === "deadline") {
				if (deadline !== undefined) throw duplicate("--deadline");
				deadline = value;
			} else {
				if (deadlineType !== undefined) throw duplicate("--deadline-type");
				deadlineType = value;
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, `checklist ${operation} ...`);
		if (issue === undefined) issue = arg;
		else if (operation === "edit" && itemId === undefined) itemId = arg;
		else throw unexpected(arg, `checklist ${operation} ...`);
	}
	if (issue === undefined) throw missing("issue", `checklist ${operation} ...`);
	if (operation === "edit" && itemId === undefined)
		throw missing("item-id", "checklist edit <issue> <item-id> ...");
	if (text !== undefined && textFile !== undefined)
		throw new CliError(
			"--text and --text-file cannot be used together.",
			1,
			"INVALID_ARGUMENT",
		);
	if (operation === "add" && text === undefined && textFile === undefined)
		throw new CliError(
			"Exactly one of --text or --text-file is required.",
			1,
			"INVALID_ARGUMENT",
		);
	if (
		operation === "edit" &&
		text === undefined &&
		textFile === undefined &&
		checked === undefined &&
		assignee === undefined &&
		deadline === undefined &&
		deadlineType === undefined
	)
		throw new CliError(
			"Checklist edit requires at least one change.",
			1,
			"INVALID_ARGUMENT",
		);
	const resolvedText =
		textFile === undefined ? text : readChecklistTextFile(textFile);
	const input: ChecklistItemInput | EditChecklistItemInput = {
		...(resolvedText === undefined ? {} : { text: resolvedText }),
		...(checked === undefined ? {} : { checked }),
		...(assignee === undefined ? {} : { assignee }),
		...(deadline === undefined && deadlineType === undefined
			? {}
			: {
					deadline: {
						date: deadline as string,
						deadlineType: deadlineType as "date" | "quarter",
					},
				}),
	};
	return { issue, itemId, input, dryRun, json };
}

export function parseChecklistDeleteArgs(
	args: string[],
): ParsedChecklistDelete {
	const positional: string[] = [];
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
			requireValue(args, index, "--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		if (arg.startsWith("--"))
			throw unexpected(arg, "checklist delete <issue> <item-id> [options]");
		positional.push(arg);
	}
	if (positional[0] === undefined)
		throw missing("issue", "checklist delete <issue> <item-id> [options]");
	if (positional[1] === undefined)
		throw missing("item-id", "checklist delete <issue> <item-id> [options]");
	if (positional.length > 2)
		throw unexpected(
			positional[2] as string,
			"checklist delete <issue> <item-id> [options]",
		);
	if (!confirm && !dryRun) throw liveConfirm("deletion");
	return { issue: positional[0], itemId: positional[1], confirm, dryRun, json };
}

export function parseChecklistClearArgs(args: string[]): ParsedChecklistClear {
	let issue: string | undefined;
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
			requireValue(args, index, "--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		if (arg.startsWith("--"))
			throw unexpected(arg, "checklist clear <issue> [options]");
		if (issue !== undefined)
			throw unexpected(arg, "checklist clear <issue> [options]");
		issue = arg;
	}
	if (issue === undefined)
		throw missing("issue", "checklist clear <issue> [options]");
	if (!confirm && !dryRun) throw liveConfirm("clear");
	return { issue, confirm, dryRun, json };
}

async function runList(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseChecklistListArgs(args);
	buildListChecklistItemsRequest(parsed.issue);
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	const items = await listChecklistItems(parsed.issue, {
		config,
		limit: parsed.limit,
	});
	writeCommandOutput(
		context,
		projectChecklistItemsForOutput(items),
		parsed.json,
	);
}

function projectChecklistItemsForOutput(
	items: readonly ChecklistItem[],
): ChecklistItem[] {
	return items.map((item) => {
		const projected = { ...item };
		Reflect.deleteProperty(projected, "textHtml");
		return projected;
	});
}

async function runAdd(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseChecklistMutationArgs(args, "add");
	const built = buildAddChecklistItemRequest(
		parsed.issue,
		parsed.input as ChecklistItemInput,
	);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	writeCommandOutput(
		context,
		await addChecklistItem(parsed.issue, parsed.input as ChecklistItemInput, {
			config,
		}),
		parsed.json,
	);
}
async function runEdit(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseChecklistMutationArgs(args, "edit");
	if (parsed.dryRun) {
		writeCommandOutput(
			context,
			buildEditChecklistPlan(
				parsed.issue,
				parsed.itemId as string,
				parsed.input,
			),
			parsed.json,
		);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	writeCommandOutput(
		context,
		await editChecklistItem(
			parsed.issue,
			parsed.itemId as string,
			parsed.input,
			{ config },
		),
		parsed.json,
	);
}
async function runDelete(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseChecklistDeleteArgs(args);
	const built = buildDeleteChecklistItemRequest(parsed.issue, parsed.itemId);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	writeCommandOutput(
		context,
		await deleteChecklistItem(parsed.issue, parsed.itemId, { config }),
		parsed.json,
	);
}
async function runClear(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseChecklistClearArgs(args);
	const built = buildClearChecklistRequest(parsed.issue);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	writeCommandOutput(
		context,
		await clearChecklist(parsed.issue, { config }),
		parsed.json,
	);
}

const CHECKLIST_DISCOVERY_VALUE_OPTIONS = new Set([
	"--format",
	"--queue",
	"--board-id",
	"--status-map",
	"--fields",
	"-f",
	"--dir",
	"--query",
	"--status",
	"--sprint",
	"--sort",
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
	"--markup-type",
	"--attachment-id",
	"--file",
	"--filename",
	"--created-by",
	"--from",
	"--to",
	"--start",
	"--duration",
	"--comment",
	"--comment-file",
	"--relationship",
	"--linked-issue",
	"--limit",
	"--text",
	"--text-file",
	"--assignee",
	"--deadline",
	"--deadline-type",
	"--description",
]);

function findChecklistCommandIndex(args: string[]): number | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (CHECKLIST_DISCOVERY_VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if (arg.startsWith("--")) {
			const name = arg.slice(0, arg.indexOf("="));
			if (CHECKLIST_DISCOVERY_VALUE_OPTIONS.has(name)) continue;
			continue;
		}
		return arg === "checklist" ? index : undefined;
	}
	return undefined;
}

function findChecklistOperation(args: string[]): [string, number] | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (CHECKLIST_DISCOVERY_VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if (arg.startsWith("--")) {
			const name = arg.slice(0, arg.indexOf("="));
			if (CHECKLIST_DISCOVERY_VALUE_OPTIONS.has(name)) continue;
			continue;
		}
		return [arg, index];
	}
	return undefined;
}

function addMutationOptions(command: CommanderCommand): void {
	command.option("--text <text>", "new item text", uniqueValue("--text"));
	command.option(
		"--text-file <path>",
		"read new item text as strict UTF-8",
		uniqueValue("--text-file"),
	);
	command.option("--checked", "mark checked", uniqueBoolean("--checked"));
	command.option("--unchecked", "mark unchecked", uniqueBoolean("--unchecked"));
	command.option("--assignee <user>", "assignee", uniqueValue("--assignee"));
	command.option(
		"--deadline <time>",
		"deadline datetime",
		uniqueValue("--deadline"),
	);
	command.option(
		"--deadline-type <date|quarter>",
		"deadline type",
		uniqueValue("--deadline-type"),
	);
	command.option(
		"--dry-run",
		"print the plan without contacting Tracker",
		uniqueBoolean("--dry-run"),
	);
}
function addConfirmOptions(command: CommanderCommand): void {
	command.option(
		"--confirm",
		"confirm the destructive operation",
		uniqueBoolean("--confirm"),
	);
	command.option(
		"--dry-run",
		"print the request without contacting Tracker",
		uniqueBoolean("--dry-run"),
	);
}
function mutationCommanderArgs(
	operation: "add" | "edit",
	issue: string,
	options: Record<string, unknown>,
	command: CommanderCommand,
	itemId?: string,
): string[] {
	const args = [operation, issue, ...(itemId === undefined ? [] : [itemId])];
	for (const key of [
		"text",
		"textFile",
		"assignee",
		"deadline",
		"deadlineType",
	] as const)
		if (options[key] !== undefined)
			args.push(
				`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}=${String(options[key])}`,
			);
	if (options.checked) args.push("--checked");
	if (options.unchecked) args.push("--unchecked");
	if (options.dryRun) args.push("--dry-run");
	if (hasJsonOption(command)) args.push("--json");
	return args;
}
function addCommandOutputOptions(command: CommanderCommand): void {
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
function uniqueValue(
	option: string,
): (value: string, previous?: string) => string {
	return (value, previous) => {
		if (previous !== undefined) throw duplicate(option);
		return value;
	};
}
function uniqueBoolean(
	option: string,
): (value: string, previous?: boolean) => boolean {
	return (_value, previous = false) => {
		if (previous) throw duplicate(option);
		return true;
	};
}
function readOption(
	arg: string,
	names: readonly string[],
): [string, string | undefined] | undefined {
	for (const name of names) {
		if (arg === `--${name}`) return [name, undefined];
		if (arg.startsWith(`--${name}=`)) return [name, arg.slice(name.length + 3)];
	}
	return undefined;
}
function requireValue(args: string[], index: number, option: string): string {
	const value = args[index];
	if (value === undefined || value.startsWith("--"))
		throw new CliError(`Missing value for ${option}.`, 1, "INVALID_ARGUMENT");
	return value;
}
function requireString(value: unknown): string {
	if (typeof value !== "string")
		throw new CliError(
			"Checklist arguments must be strings.",
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}
function normalizeCliLimit(value: string): number {
	if (!/^\d+$/.test(value))
		throw new CliError(
			"Checklist limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return normalizeChecklistLimit(Number(value));
}
function readChecklistTextFile(path: string): string {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			readFileSync(path),
		);
	} catch {
		throw new CliError(
			"Unable to read checklist text file.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}
function missing(name: string, usage: string): CliError {
	return new CliError(
		`Missing ${name}. Usage: ${usage}`,
		1,
		"INVALID_ARGUMENT",
	);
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
function liveConfirm(operation: string): CliError {
	return new CliError(
		`--confirm is required for live checklist ${operation}.`,
		1,
		"INVALID_ARGUMENT",
	);
}
