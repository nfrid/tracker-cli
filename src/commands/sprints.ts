import type { Command as CommanderCommand } from "commander";
import { writeCommandOutput } from "../cli/output.ts";
import { addResourceOutputOptions } from "../cli/register.ts";
import {
	type Environment,
	resolveTrackerConfig,
	type TrackerCliConfig,
	type TrackerConfig,
	validateTrackerConfig,
} from "../config.ts";
import { CliError } from "../errors.ts";
import {
	buildClearIssueSprintsRequest,
	buildGetSprintRequest,
	buildListBoardSprintsRequest,
	buildReplaceIssueSprintsRequest,
	clearIssueSprints,
	getSprint,
	listBoardSprints,
	normalizeBoardIdentifier,
	normalizeIssueIdentifier,
	normalizeSprintIdentifier,
	normalizeSprintLimit,
	replaceIssueSprints,
} from "../sprints/index.ts";
import type { Command, CommandContext } from "./types.ts";

export const sprintsCommand: Command = {
	name: "sprints",
	description: "List and manage v3 board sprints.",
	usage: "tracker-cli sprints <list|get|replace|clear> ...",
	async run(args, context) {
		if (!Array.isArray(args) || args.length === 0)
			throw unexpected("", sprintsCommand.usage);
		const operation = args[0];
		if (operation === "list") return runList(args.slice(1), context);
		if (operation === "get") return runGet(args.slice(1), context);
		if (operation === "replace") return runReplace(args.slice(1), context);
		if (operation === "clear") return runClear(args.slice(1), context);
		throw unexpected(String(operation), sprintsCommand.usage);
	},
};

export type ParsedSprintsList = {
	boardId?: string;
	limit?: number;
	json: boolean;
};
export type ParsedSprintsGet = { sprintId: string; json: boolean };
export type ParsedSprintsReplace = {
	issue: string;
	sprintIds: string[];
	dryRun: boolean;
	json: boolean;
};
export type ParsedSprintsClear = {
	issue: string;
	confirm: boolean;
	dryRun: boolean;
	json: boolean;
};

export function registerSprintsCommands(
	group: CommanderCommand,
	context: CommandContext,
): void {
	group.action(() => {
		context.stdout.write(group.helpInformation());
	});

	const list = group.command("list").description("List board sprints.");
	addResourceOutputOptions(list);
	list
		.option("--board-id <ID>", "board identifier", uniqueValue("--board-id"))
		.option("--limit <N>", "maximum number of sprints", uniqueValue("--limit"))
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (options: Record<string, unknown>, command: CommanderCommand) => {
				const boardId = optionFromAncestors(command, "boardId");
				const limit = options.limit;
				await sprintsCommand.run(
					[
						"list",
						...(boardId === undefined ? [] : [`--board-id=${String(boardId)}`]),
						...(limit === undefined ? [] : [`--limit=${String(limit)}`]),
						...(hasJsonOption(command) ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const get = group.command("get <sprint-id>").description("Get a sprint.");
	addResourceOutputOptions(get);
	get.option("--json", "write a versioned JSON envelope");
	get.action(
		async (
			sprintId: string,
			_options: Record<string, unknown>,
			command: CommanderCommand,
		) => {
			await sprintsCommand.run(
				["get", sprintId, ...(hasJsonOption(command) ? ["--json"] : [])],
				context,
			);
		},
	);

	const replace = group
		.command("replace <issue>")
		.description("Replace all issue sprints.");
	addResourceOutputOptions(replace);
	replace
		.option(
			"--sprint <ID>",
			"sprint identifier (repeatable)",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option("--dry-run", "print the request without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				const ids = Array.isArray(options.sprint) ? options.sprint : [];
				const args = ["replace", issue];
				for (const id of ids) args.push("--sprint", String(id));
				if (options.dryRun === true) args.push("--dry-run");
				if (hasJsonOption(command)) args.push("--json");
				await sprintsCommand.run(args, context);
			},
		);

	const clear = group
		.command("clear <issue>")
		.description("Clear all issue sprints.");
	addResourceOutputOptions(clear);
	clear
		.option(
			"--confirm",
			"confirm the live mutation",
			uniqueBoolean("--confirm"),
		)
		.option("--dry-run", "print the request without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: Record<string, unknown>,
				command: CommanderCommand,
			) => {
				const args = ["clear", issue];
				if (options.confirm === true) args.push("--confirm");
				if (options.dryRun === true) args.push("--dry-run");
				if (hasJsonOption(command)) args.push("--json");
				await sprintsCommand.run(args, context);
			},
		);
}

/** Validate every sprint operation before environment loading or command setup. */
export function validateSprintsCliArgs(args: string[]): void {
	const commandIndex = findSprintsCommandIndex(args);
	if (commandIndex === undefined) return;
	const operationIndex = findOperationIndex(args, commandIndex + 1);
	if (operationIndex === undefined) return;
	const operation = args[operationIndex];
	const tail = args.slice(operationIndex + 1);
	if (
		!(["list", "get", "replace", "clear"] as string[]).includes(operation ?? "")
	)
		throw unexpected(String(operation), sprintsCommand.usage);
	if (operation === "list") {
		if (countOptionOccurrences(args, "--board-id") > 1)
			throw duplicate("--board-id");
		validateBoardOptionValues(args);
		const parsed = parseSprintsListArgs(tail);
		if (parsed.boardId !== undefined)
			buildListBoardSprintsRequest(parsed.boardId);
		return;
	}
	if (operation === "get") {
		const parsed = parseSprintsGetArgs(tail);
		buildGetSprintRequest(parsed.sprintId);
		return;
	}
	if (operation === "replace") {
		const parsed = parseSprintsReplaceArgs(tail);
		buildReplaceIssueSprintsRequest(parsed.issue, parsed.sprintIds);
		return;
	}
	if (operation === "clear") {
		const parsed = parseSprintsClearArgs(tail);
		buildClearIssueSprintsRequest(parsed.issue);
	}
}

export function parseSprintsListArgs(args: string[]): ParsedSprintsList {
	let boardId: string | undefined;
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
		const option = readValueOption(arg, ["board-id", "limit"]);
		if (option) {
			const value =
				option[1] ?? requireOptionValue(args, ++index, `--${option[0]}`);
			if (value.startsWith("--")) throw missingValue(`--${option[0]}`);
			if (option[0] === "board-id") {
				if (boardId !== undefined) throw duplicate("--board-id");
				boardId = normalizeBoardIdentifier(value);
			} else {
				if (limit !== undefined) throw duplicate("--limit");
				limit = parseLimit(value);
			}
			continue;
		}
		if (arg.startsWith("--")) throw unexpected(arg, "sprints list [options]");
		throw unexpected(arg, "sprints list [options]");
	}
	return { boardId, limit, json };
}

export function parseSprintsGetArgs(args: string[]): ParsedSprintsGet {
	let sprintId: string | undefined;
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
		if (arg.startsWith("--"))
			throw unexpected(arg, "sprints get <sprint-id> [options]");
		if (sprintId !== undefined)
			throw unexpected(arg, "sprints get <sprint-id> [options]");
		sprintId = normalizeSprintIdentifier(arg);
	}
	if (sprintId === undefined)
		throw missing("sprint-id", "sprints get <sprint-id> [options]");
	return { sprintId, json };
}

export function parseSprintsReplaceArgs(args: string[]): ParsedSprintsReplace {
	let issue: string | undefined;
	const sprintIds: string[] = [];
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
		const option = readValueOption(arg, ["sprint"]);
		if (option) {
			const value = option[1] ?? requireOptionValue(args, ++index, "--sprint");
			if (value.startsWith("--")) throw missingValue("--sprint");
			if (sprintIds.includes(value)) throw duplicate("--sprint");
			sprintIds.push(normalizeSprintIdentifier(value));
			continue;
		}
		if (arg.startsWith("--"))
			throw unexpected(arg, "sprints replace <issue> --sprint ID [options]");
		if (issue !== undefined)
			throw unexpected(arg, "sprints replace <issue> --sprint ID [options]");
		issue = normalizeIssue(arg);
	}
	if (issue === undefined)
		throw missing("issue", "sprints replace <issue> --sprint ID [options]");
	if (sprintIds.length === 0)
		throw missing("--sprint", "sprints replace <issue> --sprint ID [options]");
	return { issue, sprintIds, dryRun, json };
}

export function parseSprintsClearArgs(args: string[]): ParsedSprintsClear {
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
			if (args[index] === undefined) throw missingValue("--format");
			continue;
		}
		if (arg.startsWith("--format=")) continue;
		if (arg.startsWith("--"))
			throw unexpected(arg, "sprints clear <issue> --confirm [options]");
		if (issue !== undefined)
			throw unexpected(arg, "sprints clear <issue> --confirm [options]");
		issue = normalizeIssue(arg);
	}
	if (issue === undefined)
		throw missing("issue", "sprints clear <issue> --confirm [options]");
	if (!confirm && !dryRun)
		throw new CliError(
			"--confirm is required for live sprint clearing.",
			1,
			"INVALID_ARGUMENT",
		);
	return { issue, confirm, dryRun, json };
}

async function runList(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseSprintsListArgs(args);
	const loaded = loadConfig(context, parsed.boardId);
	if (loaded.boardId === undefined) {
		throw new CliError(
			"A board ID is required for sprint listing.",
			1,
			"CONFIG_ERROR",
		);
	}
	const result = await listBoardSprints(loaded.boardId, {
		config: loaded.config,
		limit: parsed.limit,
	});
	writeCommandOutput(context, result, parsed.json);
}

async function runGet(args: string[], context: CommandContext): Promise<void> {
	const parsed = parseSprintsGetArgs(args);
	const result = await getSprint(parsed.sprintId, {
		config: loadConfig(context).config,
	});
	writeCommandOutput(context, result, parsed.json);
}

async function runReplace(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseSprintsReplaceArgs(args);
	const built = buildReplaceIssueSprintsRequest(parsed.issue, parsed.sprintIds);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const result = await replaceIssueSprints(parsed.issue, parsed.sprintIds, {
		config: loadConfig(context).config,
	});
	writeCommandOutput(context, result, parsed.json);
}

async function runClear(
	args: string[],
	context: CommandContext,
): Promise<void> {
	const parsed = parseSprintsClearArgs(args);
	const built = buildClearIssueSprintsRequest(parsed.issue);
	if (parsed.dryRun) {
		writeCommandOutput(context, built, parsed.json);
		return;
	}
	const result = await clearIssueSprints(parsed.issue, {
		config: loadConfig(context).config,
	});
	writeCommandOutput(context, result, parsed.json);
}

type LoadedSprintsConfig = {
	config: TrackerConfig;
	boardId?: string | number;
};

type ContextConfigSnapshot = {
	cwd?: string;
	env?: Environment;
	cli?: TrackerCliConfig;
};

function loadConfig(
	context: CommandContext,
	boardOverride?: string,
): LoadedSprintsConfig {
	const snapshot = snapshotContextConfig(context);
	const contextBoard = snapshot.cli?.boardId;
	const selectedBoard =
		boardOverride !== undefined
			? boardOverride
			: contextBoard === undefined
				? undefined
				: normalizeBoardIdentifier(contextBoard);
	const cli = Object.create(null) as TrackerCliConfig;
	if (snapshot.cli !== undefined) {
		if (snapshot.cli.queue !== undefined) cli.queue = snapshot.cli.queue;
		if (snapshot.cli.statusMap !== undefined)
			cli.statusMap = snapshot.cli.statusMap;
	}
	const resolved = resolveTrackerConfig({
		cwd: snapshot.cwd,
		env: snapshot.env,
		cli,
	});
	const config = validateTrackerConfig(resolved.config);
	return {
		config,
		boardId: selectedBoard ?? config.boardId,
	};
}

function snapshotContextConfig(context: CommandContext): ContextConfigSnapshot {
	try {
		const contextDescriptor = Object.getOwnPropertyDescriptor(
			context,
			"config",
		);
		if (contextDescriptor === undefined) return {};
		if (!("value" in contextDescriptor)) throw invalidContextConfig();
		if (contextDescriptor.value === undefined) return {};
		const config = snapshotPlainData(
			contextDescriptor.value,
			"Command context config",
		) as Record<string, unknown>;
		const allowed = new Set(["cwd", "env", "cli"]);
		for (const key of Reflect.ownKeys(config)) {
			if (typeof key !== "string" || !allowed.has(key))
				throw invalidContextConfig();
		}
		const cwd = config.cwd;
		if (cwd !== undefined && typeof cwd !== "string")
			throw invalidContextConfig();
		const env = config.env;
		if (env !== undefined) {
			if (!isPlainRecord(env)) throw invalidContextConfig();
			for (const [key, value] of Object.entries(env)) {
				if (value !== undefined && typeof value !== "string")
					throw invalidContextConfig();
				void key;
			}
		}
		const cli = config.cli;
		if (cli !== undefined) {
			if (!isPlainRecord(cli)) throw invalidContextConfig();
			for (const key of Reflect.ownKeys(cli)) {
				if (
					typeof key !== "string" ||
					!["queue", "boardId", "statusMap"].includes(key)
				)
					throw invalidContextConfig();
			}
		}
		return {
			...(cwd === undefined ? {} : { cwd }),
			...(env === undefined ? {} : { env: env as Environment }),
			...(cli === undefined ? {} : { cli: cli as TrackerCliConfig }),
		};
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidContextConfig();
	}
}

function snapshotPlainData(value: unknown, label: string): unknown {
	const active = new WeakSet<object>();
	function clone(input: unknown): unknown {
		if (
			input === undefined ||
			typeof input === "string" ||
			typeof input === "number" ||
			typeof input === "boolean"
		)
			return input;
		if (input === null || typeof input !== "object" || Array.isArray(input))
			throw invalidContextConfig();
		if (active.has(input)) throw invalidContextConfig();
		active.add(input);
		try {
			const prototype = Object.getPrototypeOf(input);
			if (prototype !== Object.prototype && prototype !== null)
				throw invalidContextConfig();
			const result = Object.create(null) as Record<string, unknown>;
			const keys = Reflect.ownKeys(input);
			for (const key of keys) {
				if (typeof key !== "string") throw invalidContextConfig();
				const descriptor = Object.getOwnPropertyDescriptor(input, key);
				if (descriptor === undefined || !("value" in descriptor))
					throw invalidContextConfig();
				result[key] = clone(descriptor.value);
			}
			return result;
		} finally {
			active.delete(input);
		}
	}
	void label;
	return clone(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function invalidContextConfig(): CliError {
	return new CliError(
		"Command context configuration is invalid.",
		1,
		"INVALID_ARGUMENT",
	);
}

function optionFromAncestors(command: CommanderCommand, name: string): unknown {
	for (
		let current: CommanderCommand | null = command;
		current;
		current = current.parent
	) {
		const options = current.opts();
		if (Object.hasOwn(options, name) && options[name] !== undefined)
			return options[name];
	}
	return undefined;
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
function findSprintsCommandIndex(args: string[]): number | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if ([...VALUE_OPTIONS].some((value) => arg.startsWith(`${value}=`)))
			continue;
		if (arg === "sprints") return index;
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
const VALUE_OPTIONS = new Set([
	"--format",
	"--queue",
	"--board-id",
	"--status-map",
	"--limit",
	"--sprint",
]);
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
function validateBoardOptionValues(args: string[]): void {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--board-id") {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("--"))
				throw missingValue("--board-id");
			normalizeBoardIdentifier(value);
			index += 1;
			continue;
		}
		if (arg?.startsWith("--board-id=")) {
			const value = arg.slice("--board-id=".length);
			if (value.startsWith("--")) throw missingValue("--board-id");
			normalizeBoardIdentifier(value);
		}
	}
}
function countOptionOccurrences(args: string[], target: string): number {
	let count = 0;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === target) {
			count += 1;
			index += 1;
		} else if (arg?.startsWith(`${target}=`)) {
			count += 1;
		}
	}
	return count;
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
			"Sprint arguments must be strings.",
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}
function normalizeIssue(value: string): string {
	return normalizeIssueIdentifier(value);
}
function parseLimit(value: string): number {
	if (!/^\d+$/.test(value.trim()))
		throw new CliError(
			"Sprint limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return normalizeSprintLimit(Number(value));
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
): (_value: string, previous?: boolean) => boolean {
	return (_value, previous = false) => {
		if (previous) throw duplicate(option);
		return true;
	};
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
