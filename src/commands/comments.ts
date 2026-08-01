import { readFileSync } from "node:fs";
import { type Command as CommanderCommand, Option } from "commander";
import { writeCommandOutput } from "../cli/output.ts";
import { addResourceOutputOptions } from "../cli/register.ts";
import {
	addComment,
	deleteComment,
	editComment,
	listComments,
} from "../comments/client.ts";
import {
	buildAddCommentRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
	normalizeCommentLimit,
	normalizeCommentText,
} from "../comments/requests.ts";
import type { AddCommentInput, CommentExpand } from "../comments/types.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { normalizeOpaqueIdentifier } from "../tracker/identifiers.ts";
import type { Command, CommandContext } from "./types.ts";

export const commentsCommand: Command = {
	name: "comments",
	description: "List and manage v3 issue comments.",
	usage: "tracker-cli comments <list|add|edit|delete> ...",
	async run(args, context) {
		if (!Array.isArray(args) || args.length === 0) {
			throw unexpected("", commentsCommand.usage);
		}
		const operation = args[0];
		if (operation === "list") {
			await runList(args.slice(1), context);
			return;
		}
		if (operation === "add") {
			await runAdd(args.slice(1), context);
			return;
		}
		if (operation === "edit") {
			await runEdit(args.slice(1), context);
			return;
		}
		if (operation === "delete") {
			await runDelete(args.slice(1), context);
			return;
		}
		throw unexpected(String(operation), commentsCommand.usage);
	},
};

export type ParsedCommentsList = {
	issue: string;
	limit?: number;
	expand?: CommentExpand;
	id?: string;
	json: boolean;
};

export type ParsedCommentsMutation = {
	issue: string;
	commentId: string;
	input: AddCommentInput;
	dryRun: boolean;
	json: boolean;
};

export type ParsedCommentsDelete = {
	issue: string;
	commentId: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};

export function parseCommentsListArgs(args: string[]): ParsedCommentsList {
	let issue: string | undefined;
	let limit: number | undefined;
	let expand: CommentExpand | undefined;
	let id: string | undefined;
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
		const option = readValueOption(arg, ["limit", "expand", "id"]);
		if (option !== undefined) {
			const [name, inline] = option;
			const value = inline ?? requireOptionValue(args, ++index, `--${name}`);
			if (name === "limit") {
				if (limit !== undefined) throw duplicate(`--${name}`);
				limit = normalizeCliLimit(value);
			} else if (name === "expand") {
				if (expand !== undefined) throw duplicate(`--${name}`);
				expand = normalizeExpand(value);
			} else {
				if (id !== undefined) throw duplicate(`--${name}`);
				id = value;
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "comments list <issue> [options]");
		if (issue !== undefined)
			throw unexpected(arg, "comments list <issue> [options]");
		issue = arg;
	}
	if (issue === undefined)
		throw missing("issue", "comments list <issue> [options]");
	return { issue, limit, expand, id, json };
}

export function parseCommentsAddArgs(args: string[]): ParsedCommentsMutation {
	return parseMutationArgs(args, "add");
}

export function parseCommentsEditArgs(args: string[]): ParsedCommentsMutation {
	return parseMutationArgs(args, "edit");
}

export function parseCommentsDeleteArgs(args: string[]): ParsedCommentsDelete {
	let issue: string | undefined;
	let commentId: string | undefined;
	let confirm = false;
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
		if (arg === "--confirm") {
			if (confirm) throw duplicate("--confirm");
			confirm = true;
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
			throw unexpected(arg, "comments delete <issue> <comment-id> [options]");
		if (issue === undefined) issue = arg;
		else if (commentId === undefined) commentId = arg;
		else
			throw unexpected(arg, "comments delete <issue> <comment-id> [options]");
	}
	if (issue === undefined)
		throw missing("issue", "comments delete <issue> <comment-id> [options]");
	if (commentId === undefined)
		throw missing(
			"comment-id",
			"comments delete <issue> <comment-id> [options]",
		);
	if (!dryRun && !confirm) {
		throw new CliError(
			"--confirm is required for live comment deletion.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return { issue, commentId, confirm, dryRun, json };
}

/** Register the nested comments group through the Phase 9 resource seam. */
export function registerCommentsCommands(
	group: CommanderCommand,
	context: CommandContext,
): void {
	group.addOption(new Option("--json", "write a versioned JSON envelope"));
	group.action(() => {
		context.stdout.write(group.helpInformation());
	});

	const list = group
		.command("list <issue>")
		.description("List issue comments.");
	addCommandOutputOptions(list);
	list
		.option(
			"--limit <n>",
			"maximum number of comments",
			uniqueOptionValue("--limit"),
		)
		.option(
			"--expand <attachments|html|all>",
			"expand comment fields",
			uniqueOptionValue("--expand"),
		)
		.option(
			"--id <comment-id>",
			"start after comment ID",
			uniqueOptionValue("--id"),
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await commentsCommand.run(
					[
						"list",
						issue,
						...(options.limit === undefined
							? []
							: [`--limit=${String(options.limit)}`]),
						...(options.expand === undefined
							? []
							: [`--expand=${String(options.expand)}`]),
						...(options.id === undefined ? [] : [`--id=${String(options.id)}`]),
						...(hasJsonOption(command) ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const add = group.command("add <issue>").description("Add an issue comment.");
	addCommandOutputOptions(add);
	add
		.option("--text <text>", "comment text", uniqueOptionValue("--text"))
		.option(
			"--text-file <path>",
			"read comment text as UTF-8",
			uniqueOptionValue("--text-file"),
		)
		.option(
			"--markup-type <type>",
			"comment markup type",
			uniqueOptionValue("--markup-type"),
		)
		.option(
			"--attachment-id <attachment-id>",
			"repeatable attachment ID",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option(
			"--notify-followers",
			"add the commenter to issue followers",
			exclusiveNotifyOption("--notify-followers", true),
		)
		.option(
			"--no-notify-followers",
			"do not add the commenter to issue followers",
			exclusiveNotifyOption("--no-notify-followers", false),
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
				const args = mutationCommanderArgs("add", issue, options, command);
				await commentsCommand.run(args, context);
			},
		);

	const edit = group
		.command("edit <issue> <comment-id>")
		.description("Edit an issue comment.");
	addCommandOutputOptions(edit);
	edit
		.option("--text <text>", "comment text", uniqueOptionValue("--text"))
		.option(
			"--text-file <path>",
			"read comment text as UTF-8",
			uniqueOptionValue("--text-file"),
		)
		.option(
			"--markup-type <type>",
			"comment markup type",
			uniqueOptionValue("--markup-type"),
		)
		.option(
			"--attachment-id <attachment-id>",
			"repeatable attachment ID",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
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
				commentId: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				const args = mutationCommanderArgs(
					"edit",
					issue,
					options,
					command,
					commentId,
				);
				await commentsCommand.run(args, context);
			},
		);

	const remove = group
		.command("delete <issue> <comment-id>")
		.description("Delete an issue comment.");
	addCommandOutputOptions(remove);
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
				commentId: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				await commentsCommand.run(
					[
						"delete",
						issue,
						commentId,
						...(options.confirm ? ["--confirm"] : []),
						...(options.dryRun ? ["--dry-run"] : []),
						...(hasJsonOption(command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
}

async function runList(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseCommentsListArgs(args);
	// The builder performs identifier and query validation before config resolution.
	buildListCommentsRequest(parsed.issue, {
		expand: parsed.expand,
		id: parsed.id,
		perPage: 50,
	});
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	const data = await listComments(parsed.issue, {
		config,
		limit: parsed.limit,
		expand: parsed.expand,
		id: parsed.id,
	});
	writeCommandOutput(context, data, parsed.json);
}

async function runAdd(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseCommentsAddArgs(args);
	const built = buildAddCommentRequest(parsed.issue, parsed.input);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	const data = await addComment(parsed.issue, parsed.input, { config });
	writeCommandOutput(context, data, parsed.json);
}

async function runEdit(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseCommentsEditArgs(args);
	normalizeOpaqueIdentifier(parsed.issue);
	const built = buildEditCommentRequest(
		parsed.issue,
		parsed.commentId,
		parsed.input,
	);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	const data = await editComment(parsed.issue, parsed.commentId, parsed.input, {
		config,
	});
	writeCommandOutput(context, data, parsed.json);
}

async function runDelete(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseCommentsDeleteArgs(args);
	normalizeOpaqueIdentifier(parsed.issue);
	const built = buildDeleteCommentRequest(parsed.issue, parsed.commentId);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const config = validateTrackerConfig(
		resolveTrackerConfig(context.config).config,
	);
	const data = await deleteComment(parsed.issue, parsed.commentId, { config });
	writeCommandOutput(context, data, parsed.json);
}

function parseMutationArgs(
	args: string[],
	operation: "add" | "edit",
): ParsedCommentsMutation {
	let issue: string | undefined;
	let commentId: string | undefined;
	let text: string | undefined;
	let textFile: string | undefined;
	let markupType: string | undefined;
	const attachmentIds: string[] = [];
	let notifyFollowers = false;
	let notifySpecified = false;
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
		if (arg === "--notify-followers" || arg === "--no-notify-followers") {
			if (operation !== "add")
				throw unexpected(arg, `comments ${operation} ...`);
			if (notifySpecified) {
				if (notifyFollowers === (arg === "--notify-followers")) {
					throw duplicate(arg);
				}
				throw new CliError(
					"--notify-followers and --no-notify-followers are mutually exclusive.",
					1,
					"INVALID_ARGUMENT",
				);
			}
			notifySpecified = true;
			notifyFollowers = arg === "--notify-followers";
			continue;
		}
		if (arg === "--color" || arg === "--no-color") continue;
		if (arg === "--format") {
			index += 1;
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		if (arg === "--attachment-id" || arg.startsWith("--attachment-id=")) {
			const value = arg.startsWith("--attachment-id=")
				? arg.slice("--attachment-id=".length)
				: requireOptionValue(args, ++index, "--attachment-id");
			attachmentIds.push(value);
			continue;
		}
		const option = readValueOption(arg, ["text", "text-file", "markup-type"]);
		if (option !== undefined) {
			const [name, inline] = option;
			const value = inline ?? requireOptionValue(args, ++index, `--${name}`);
			if (name === "text") {
				if (text !== undefined) throw duplicate("--text");
				text = value;
			} else if (name === "text-file") {
				if (textFile !== undefined) throw duplicate("--text-file");
				textFile = value;
			} else {
				if (markupType !== undefined) throw duplicate("--markup-type");
				markupType = value;
			}
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, `comments ${operation} ...`);
		if (issue === undefined) issue = arg;
		else if (operation === "edit" && commentId === undefined) commentId = arg;
		else throw unexpected(arg, `comments ${operation} ...`);
	}

	if (issue === undefined) throw missing("issue", `comments ${operation} ...`);
	if (operation === "edit" && commentId === undefined) {
		throw missing("comment-id", "comments edit <issue> <comment-id> ...");
	}
	if (text !== undefined && textFile !== undefined) {
		throw new CliError(
			"--text and --text-file cannot be used together.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (text === undefined && textFile === undefined) {
		throw new CliError(
			"Exactly one of --text or --text-file is required.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	const resolvedText =
		textFile === undefined ? text : readCommentTextFile(textFile);
	const input: AddCommentInput = {
		text: normalizeCommentText(resolvedText),
		...(markupType === undefined ? {} : { markupType }),
		...(attachmentIds.length === 0 ? {} : { attachmentIds }),
		...(operation === "add" && notifySpecified ? { notifyFollowers } : {}),
	};
	return { issue, commentId: commentId ?? "", input, dryRun, json };
}

function readCommentTextFile(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch {
		throw new CliError(
			"Unable to read comment text file.",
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
	commentId?: string,
): string[] {
	const args = [
		operation,
		issue,
		...(commentId === undefined ? [] : [commentId]),
	];
	if (options.text !== undefined) args.push(`--text=${String(options.text)}`);
	if (options.textFile !== undefined)
		args.push(`--text-file=${String(options.textFile)}`);
	if (options.markupType !== undefined)
		args.push(`--markup-type=${String(options.markupType)}`);
	for (const id of (options.attachmentId as string[] | undefined) ?? []) {
		args.push(`--attachment-id=${id}`);
	}
	if (
		typeof options.notifyFollowers === "object" &&
		options.notifyFollowers !== null
	) {
		const notify = options.notifyFollowers as { value?: boolean };
		if (notify.value === true) args.push("--notify-followers");
		if (notify.value === false) args.push("--no-notify-followers");
	}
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
): (value: string, previous?: boolean) => boolean {
	return (_value, previous = false) => {
		if (previous) throw duplicate(option);
		return true;
	};
}

function exclusiveNotifyOption(
	option: string,
	value: boolean,
): (raw: string, previous?: { value: boolean }) => { value: boolean } {
	return (_raw, previous) => {
		if (previous !== undefined) {
			if (previous.value === value) throw duplicate(option);
			throw new CliError(
				"--notify-followers and --no-notify-followers are mutually exclusive.",
				1,
				"INVALID_ARGUMENT",
			);
		}
		return { value };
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
			"Comment arguments must be strings.",
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}

function normalizeCliLimit(value: string): number {
	if (!/^\d+$/.test(value.trim()))
		throw new CliError(
			"Comment limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return normalizeCommentLimit(Number(value));
}

function normalizeExpand(value: string): CommentExpand {
	if (value !== "attachments" && value !== "html" && value !== "all") {
		throw new CliError(
			"expand must be one of attachments, html, or all.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return value;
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
