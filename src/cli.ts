import { Command as CommanderCommand, CommanderError, Option } from "commander";
import { writeCliJsonError } from "./cli/errors.ts";
import {
	type ColorMode,
	escapeTerminalText,
	isOutputFormat,
	type OutputFormat,
} from "./cli/format.ts";
import { redactSecrets } from "./cli/output.ts";
import { registerResourceCommand } from "./cli/register.ts";
import { attachmentsCommand } from "./commands/attachments.ts";
import {
	commentsCommand,
	registerCommentsCommands,
} from "./commands/comments.ts";
import { configCommand } from "./commands/config.ts";
import { createCommand } from "./commands/create.ts";
import { issueCommand } from "./commands/issue.ts";
import { searchCommand } from "./commands/search.ts";
import { statusCommand } from "./commands/status.ts";
import { transitionsCommand } from "./commands/transitions.ts";
import type { CommandContext, OutputPreferences } from "./commands/types.ts";
import { updateCommand } from "./commands/update.ts";
import { CliError } from "./errors.ts";
import { TrackerApiError } from "./tracker/client.ts";

const VERSION = "0.1.0";

function createProgram(context: CommandContext): CommanderCommand {
	const program = new CommanderCommand();

	program
		.name("tracker-cli")
		.description(
			"A Bun-powered CLI for extracting and refining Yandex Tracker ticket data.",
		)
		.version(VERSION, "-v, --version", "output the version number")
		.showSuggestionAfterError()
		.exitOverride()
		.configureOutput({
			writeOut: (text) => context.stdout.write(text),
			writeErr: (text) => context.stderr.write(text),
			outputError: () => {},
		});

	addOutputOptions(program);
	program.addOption(new Option("--json", "write versioned JSON envelopes"));
	addConfigOptions(program, false);

	program.addHelpText(
		"after",
		`
Environment:
  YANDEX_TRACKER_ORG_ID       Yandex Tracker organization ID
  YANDEX_TRACKER_TOKEN        OAuth or IAM token for Yandex Tracker API
  YANDEX_TRACKER_TOKEN_TYPE   Token type: oauth (default) or iam
  YANDEX_TRACKER_CLOUD_ORG_ID Optional cloud organization ID; uses X-Cloud-Org-ID
  YANDEX_TRACKER_QUEUE        Default Tracker queue (or use --queue)
  YANDEX_TRACKER_BOARD_ID     Default Tracker board ID (or use --board-id)
  YANDEX_TRACKER_STATUS_MAP   JSON object of status aliases (or use --status-map)
  .tracker.json               Nearest-parent non-secret project defaults
`,
	);

	program
		.command(`${issueCommand.name} <issue-key>`)
		.description(issueCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option(
			"-f, --fields <fields>",
			"comma-separated fields to include, or 'all' for all fields",
			"summary,description,comments,mergeRequests",
		)
		.option("--raw", "skip output formatting")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issueKey: string,
				options: { fields: string; raw?: boolean; json?: boolean },
			) => {
				const json = options.json || program.opts().json === true;
				await issueCommand.run(
					[
						issueKey,
						"--fields",
						options.fields,
						...(options.raw ? ["--raw"] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	program.command(createCommand.name).description(createCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option("--summary <text>", "issue summary")
		.option("--description <text>", "issue description")
		.option(
			"--description-file <path>",
			"read the issue description from a UTF-8 file",
		)
		.option("--queue <key>", "Tracker queue")
		.option("--type <key>", "issue type")
		.option("--priority <key>", "issue priority")
		.option("--assignee <login>", "issue assignee")
		.option("--parent <issue-key>", "parent issue key")
		.option("--sprint <key>", "issue sprint")
		.option(
			"--tag <tag>",
			"repeatable issue tag",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option(
			"--field <key=value|key:=json>",
			"repeatable generic issue field",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option("--dry-run", "print the request without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (options: {
				summary?: string;
				description?: string;
				descriptionFile?: string;
				queue?: string;
				type?: string;
				priority?: string;
				assignee?: string;
				parent?: string;
				sprint?: string;
				tag?: string[];
				field?: string[];
				dryRun?: boolean;
				json?: boolean;
			}) => {
				const globalOptions = program.opts() as {
					json?: boolean;
					queue?: string;
				};
				const args = createCommandArgs(options, globalOptions);
				await createCommand.run(args, context);
			},
		);

	program
		.command(`${updateCommand.name} <issue-key>`)
		.description(updateCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option("--summary <text>", "new issue summary")
		.option("--description <text>", "new issue description")
		.option(
			"--description-file <path>",
			"read the issue description from a UTF-8 file",
		)
		.option("--queue <key>", "issue queue")
		.option("--type <key>", "issue type")
		.option("--priority <key>", "issue priority")
		.option("--assignee <login>", "issue assignee")
		.option("--parent <issue-key>", "parent issue key")
		.option("--sprint <key>", "issue sprint")
		.option(
			"--tag <tag>",
			"repeatable issue tag",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option(
			"--field <key=value|key:=json>",
			"repeatable generic issue field",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option(
			"--unset <assignee|sprint>",
			"clear an issue field",
			(value: string, previous: string[] = []) => [...previous, value],
			[],
		)
		.option(
			"--clear-tags",
			"clear all issue tags",
			(_value: string, previous: number = 0) => previous + 1,
			0,
		)
		.option("--dry-run", "print the request without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issueKey: string,
				options: {
					summary?: string;
					description?: string;
					descriptionFile?: string;
					queue?: string;
					type?: string;
					priority?: string;
					assignee?: string;
					parent?: string;
					sprint?: string;
					tag?: string[];
					field?: string[];
					unset?: string[];
					clearTags?: number;
					dryRun?: boolean;
					json?: boolean;
				},
			) => {
				const globalOptions = program.opts() as {
					json?: boolean;
					queue?: string;
				};
				const args = updateCommandArgs(issueKey, options, globalOptions);
				await updateCommand.run(args, context);
			},
		);

	program
		.command(`${transitionsCommand.name} <issue-key>`)
		.description(transitionsCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option("--json", "write a versioned JSON envelope")
		.action(async (issueKey: string, options: { json?: boolean }) => {
			const json = options.json || program.opts().json === true;
			await transitionsCommand.run(
				[issueKey, ...(json ? ["--json"] : [])],
				context,
			);
		});

	program
		.command(`${statusCommand.name} <issue-key> <target>`)
		.description(statusCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option("--resolution <key>", "resolution key for a closing transition")
		.option("--status-map <json>", "JSON object of status aliases")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issueKey: string,
				target: string,
				options: { resolution?: string; statusMap?: string; json?: boolean },
			) => {
				const globalOptions = program.opts() as {
					json?: boolean;
					statusMap?: string;
				};
				const json = options.json || globalOptions.json === true;
				const statusMap = options.statusMap ?? globalOptions.statusMap;
				await statusCommand.run(
					[
						issueKey,
						target,
						...(options.resolution === undefined
							? []
							: [`--resolution=${options.resolution}`]),
						...(statusMap === undefined ? [] : [`--status-map=${statusMap}`]),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	program.command(searchCommand.name).description(searchCommand.description);
	addOutputOptions(program.commands.at(-1) as CommanderCommand);
	(program.commands.at(-1) as CommanderCommand)
		.option("--query <tql>", "raw Tracker query")
		.option("--queue <queue>", "Tracker queue")
		.option("--assignee <value>", "assignee filter")
		.option("--status <value>", "status filter")
		.option("--sprint <value>", "sprint filter")
		.option("--closed", "search resolved issues only")
		.option("--sort <sort>", "sort fields, for example summary:asc")
		.option("--fields <fields>", "comma-separated fields, or 'all'")
		.option("--limit <n>", "maximum number of issues")
		.option("--count", "return only the matching issue count")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (options: {
				query?: string;
				queue?: string;
				assignee?: string;
				status?: string;
				sprint?: string;
				closed?: boolean;
				sort?: string;
				fields?: string;
				limit?: string;
				count?: boolean;
				json?: boolean;
			}) => {
				const globalOptions = program.opts() as {
					json?: boolean;
					queue?: string;
				};
				const args = searchCommandArgs(options, globalOptions);
				await searchCommand.run(args, context);
			},
		);

	const attachments = program
		.command(`${attachmentsCommand.name} [issue-key]`)
		.description(attachmentsCommand.description);
	addOutputOptions(attachments);
	attachments
		.option(
			"--dir <path>",
			"directory to write files into; defaults to a temp dir",
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issueKey: string | undefined,
				options: { dir?: string; json?: boolean },
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						...(issueKey === undefined ? [] : [issueKey]),
						...(options.dir === undefined ? [] : ["--dir", options.dir]),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const attachmentList = attachments
		.command("list <issue>")
		.description("List official issue attachments.");
	addOutputOptions(attachmentList);
	attachmentList
		.option("--limit <n>", "maximum number of attachments (1-1000)")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: { limit?: string; json?: boolean },
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						"list",
						issue,
						...(options.limit === undefined ? [] : ["--limit", options.limit]),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const attachmentUpload = attachments
		.command("upload <issue>")
		.description("Upload one file to an issue.");
	addOutputOptions(attachmentUpload);
	attachmentUpload
		.requiredOption("--file <path>", "file to upload")
		.option("--filename <name>", "multipart filename")
		.option("--dry-run", "print the multipart plan without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: {
					file: string;
					filename?: string;
					dryRun?: boolean;
					json?: boolean;
				},
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						"upload",
						issue,
						"--file",
						options.file,
						...(options.filename === undefined
							? []
							: ["--filename", options.filename]),
						...(options.dryRun ? ["--dry-run"] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const attachmentUploadTemp = attachments
		.command("upload-temp")
		.description("Upload one file to the temporary attachment endpoint.");
	addOutputOptions(attachmentUploadTemp);
	attachmentUploadTemp
		.requiredOption("--file <path>", "file to upload")
		.option("--filename <name>", "multipart filename")
		.option("--dry-run", "print the multipart plan without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				options: {
					file: string;
					filename?: string;
					dryRun?: boolean;
					json?: boolean;
				},
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						"upload-temp",
						"--file",
						options.file,
						...(options.filename === undefined
							? []
							: ["--filename", options.filename]),
						...(options.dryRun ? ["--dry-run"] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const attachmentDownload = attachments
		.command("download <issue> <file-id>")
		.description("Download one official issue attachment.");
	addOutputOptions(attachmentDownload);
	attachmentDownload
		.option("--filename <name>", "direct API filename")
		.option(
			"--dir <path>",
			"directory to write files into; defaults to a temp dir",
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				fileId: string,
				options: { filename?: string; dir?: string; json?: boolean },
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						"download",
						issue,
						fileId,
						...(options.filename === undefined
							? []
							: ["--filename", options.filename]),
						...(options.dir === undefined ? [] : ["--dir", options.dir]),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	const attachmentDelete = attachments
		.command("delete <issue> <file-id>")
		.description("Delete one official issue attachment.");
	addOutputOptions(attachmentDelete);
	attachmentDelete
		.option("--confirm", "confirm permanent deletion")
		.option("--dry-run", "print the delete plan without contacting Tracker")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				fileId: string,
				options: { confirm?: boolean; dryRun?: boolean; json?: boolean },
				command: CommanderCommand,
			) => {
				const json = attachmentJson(options, command);
				await attachmentsCommand.run(
					[
						"delete",
						issue,
						fileId,
						...(options.confirm ? ["--confirm"] : []),
						...(options.dryRun ? ["--dry-run"] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	registerResourceCommand(
		program,
		{
			name: commentsCommand.name,
			description: commentsCommand.description,
			register: (group) => registerCommentsCommands(group, context),
		},
		{ includeConfig: false },
	);

	const config = program
		.command(configCommand.name)
		.description(configCommand.description);
	addOutputOptions(config);
	addConfigOptions(config);

	for (const operation of ["show", "check"] as const) {
		const subcommand = config
			.command(operation)
			.description(
				operation === "show"
					? "Show sanitized effective configuration."
					: "Validate project and effective Tracker configuration.",
			);
		addOutputOptions(subcommand);
		addConfigOptions(subcommand);
		subcommand.action((_options, command: CommanderCommand) => {
			configCommand.run(configArgs(operation, command), context);
		});
	}

	return program;
}

function createCommandArgs(
	options: {
		summary?: string;
		description?: string;
		descriptionFile?: string;
		queue?: string;
		type?: string;
		priority?: string;
		assignee?: string;
		parent?: string;
		sprint?: string;
		tag?: string[];
		field?: string[];
		dryRun?: boolean;
		json?: boolean;
	},
	globalOptions: { json?: boolean; queue?: string },
): string[] {
	const args: string[] = [];
	const values: Array<[string, string | undefined]> = [
		["summary", options.summary],
		["description", options.description],
		["description-file", options.descriptionFile],
		["queue", options.queue ?? globalOptions.queue],
		["type", options.type],
		["priority", options.priority],
		["assignee", options.assignee],
		["parent", options.parent],
		["sprint", options.sprint],
	];
	for (const [name, value] of values) {
		if (value !== undefined) args.push(`--${name}=${value}`);
	}
	for (const tag of options.tag ?? []) args.push(`--tag=${tag}`);
	for (const field of options.field ?? []) args.push(`--field=${field}`);
	if (options.dryRun) args.push("--dry-run");
	if (options.json || globalOptions.json) args.push("--json");
	return args;
}

function updateCommandArgs(
	issueKey: string,
	options: {
		summary?: string;
		description?: string;
		descriptionFile?: string;
		queue?: string;
		type?: string;
		priority?: string;
		assignee?: string;
		parent?: string;
		sprint?: string;
		tag?: string[];
		field?: string[];
		unset?: string[];
		clearTags?: number;
		dryRun?: boolean;
		json?: boolean;
	},
	globalOptions: { json?: boolean; queue?: string },
): string[] {
	const args = [issueKey];
	const values: Array<[string, string | undefined]> = [
		["summary", options.summary],
		["description", options.description],
		["description-file", options.descriptionFile],
		["queue", options.queue ?? globalOptions.queue],
		["type", options.type],
		["priority", options.priority],
		["assignee", options.assignee],
		["parent", options.parent],
		["sprint", options.sprint],
	];
	for (const [name, value] of values) {
		if (value !== undefined) args.push(`--${name}=${value}`);
	}
	for (const tag of options.tag ?? []) args.push(`--tag=${tag}`);
	for (const field of options.field ?? []) args.push(`--field=${field}`);
	for (const field of options.unset ?? []) args.push(`--unset=${field}`);
	for (let index = 0; index < (options.clearTags ?? 0); index += 1) {
		args.push("--clear-tags");
	}
	if (options.dryRun) args.push("--dry-run");
	if (options.json || globalOptions.json) args.push("--json");
	return args;
}

function searchCommandArgs(
	options: {
		query?: string;
		queue?: string;
		assignee?: string;
		status?: string;
		sprint?: string;
		closed?: boolean;
		sort?: string;
		fields?: string;
		limit?: string;
		count?: boolean;
		json?: boolean;
	},
	globalOptions: { json?: boolean; queue?: string },
): string[] {
	const args: string[] = [];
	const values: Array<[string, string | undefined]> = [
		["query", options.query],
		["queue", options.queue ?? globalOptions.queue],
		["assignee", options.assignee],
		["status", options.status],
		["sprint", options.sprint],
		["sort", options.sort],
		["fields", options.fields],
		["limit", options.limit],
	];
	for (const [name, value] of values) {
		if (value !== undefined) args.push(`--${name}`, value);
	}
	if (options.closed) args.push("--closed");
	if (options.count) args.push("--count");
	if (options.json || globalOptions.json) args.push("--json");
	return args;
}

function attachmentJson(
	options: { json?: boolean },
	command: CommanderCommand,
): boolean {
	return (
		options.json === true ||
		(command.optsWithGlobals() as { json?: boolean }).json === true
	);
}

function addOutputOptions(command: CommanderCommand): void {
	command.addOption(new Option("--format <format>", "output format"));
	command.addOption(new Option("--color", "force colored output"));
	command.addOption(new Option("--no-color", "disable colored output"));
}

function addConfigOptions(command: CommanderCommand, includeJson = true): void {
	command.addOption(new Option("--queue <queue>", "default Tracker queue"));
	command.addOption(
		new Option("--board-id <boardId>", "default Tracker board ID"),
	);
	command.addOption(
		new Option("--status-map <json>", "JSON object of status aliases"),
	);
	if (includeJson) {
		command.addOption(new Option("--json", "write a versioned JSON envelope"));
	}
}

type ConfigCliOptions = {
	json?: boolean;
	queue?: string;
	boardId?: string;
	statusMap?: string;
};

function configArgs(
	operation: "show" | "check",
	command: CommanderCommand,
): string[] {
	const options = command.optsWithGlobals() as ConfigCliOptions;
	return [
		operation,
		...(options.json ? ["--json"] : []),
		...(options.queue === undefined ? [] : ["--queue", options.queue]),
		...(options.boardId === undefined ? [] : ["--board-id", options.boardId]),
		...(options.statusMap === undefined
			? []
			: ["--status-map", options.statusMap]),
	];
}

export async function runCli(
	args: string[],
	context: CommandContext = {
		stdout: process.stdout,
		stderr: process.stderr,
	},
): Promise<void> {
	try {
		validateOutputOptions(args);
		const output = resolveOutputPreferences(args, context);
		const resolvedContext: CommandContext = { ...context, output };
		if (
			isJsonMode(args) &&
			!isHelpOrVersion(args) &&
			(isBareConfigInvocation(args) || !hasCommand(args))
		) {
			throw new CliError(
				"A command is required (issue, attachments, comments, create, update, transitions, status, search, or config operation)",
				1,
				"INVALID_ARGUMENT",
			);
		}
		await createProgram(resolvedContext).parseAsync(args, { from: "user" });
	} catch (error) {
		if (
			error instanceof CommanderError &&
			(error.code === "commander.helpDisplayed" ||
				error.code === "commander.version")
		) {
			return;
		}

		if (isJsonMode(args)) {
			writeCliJsonError(context, error);
		}

		throw error;
	}
}

export function isJsonMode(args: string[]): boolean {
	return args.some((arg) => arg === "--json");
}

export function isHelpOrVersion(args: string[]): boolean {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (CLI_OPTIONS_WITH_VALUES.has(arg)) {
			index += 1;
			continue;
		}
		if (
			[...CLI_OPTIONS_WITH_VALUES].some((option) =>
				arg.startsWith(`${option}=`),
			)
		) {
			continue;
		}
		if (
			arg === "--help" ||
			arg === "-h" ||
			arg === "--version" ||
			arg === "-v"
		) {
			return true;
		}
	}
	return false;
}

export function validateOutputOptions(args: string[]): void {
	if (isHelpOrVersion(args)) return;
	let format: string | undefined;
	let formatCount = 0;
	let colorCount = 0;
	let noColorCount = 0;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--format") {
			formatCount += 1;
			format = args[++index];
			continue;
		}
		if (arg?.startsWith("--format=")) {
			formatCount += 1;
			format = arg.slice("--format=".length);
			continue;
		}
		if (arg === "--color") {
			colorCount += 1;
			continue;
		}
		if (arg === "--no-color") {
			noColorCount += 1;
		}
	}

	if (formatCount > 1) {
		throw invalidOutputArgument("--format may be supplied only once.");
	}
	if (formatCount === 1 && !isOutputFormat(format ?? "")) {
		throw invalidOutputArgument(`Invalid output format: ${String(format)}.`);
	}
	if (isJsonMode(args) && formatCount > 0) {
		throw invalidOutputArgument("--json cannot be combined with --format.");
	}
	if (colorCount > 0 && noColorCount > 0) {
		throw invalidOutputArgument("--color cannot be combined with --no-color.");
	}
	if (colorCount > 1 || noColorCount > 1) {
		throw invalidOutputArgument("Color options may be supplied only once.");
	}
}

function invalidOutputArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}

export function resolveOutputPreferences(
	args: string[],
	context: CommandContext,
): OutputPreferences {
	let format: OutputFormat = "auto";
	let explicitFormat = false;
	let color: ColorMode = "auto";
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--format") {
			format = args[++index] as OutputFormat;
			explicitFormat = true;
		} else if (arg?.startsWith("--format=")) {
			format = arg.slice("--format=".length) as OutputFormat;
			explicitFormat = true;
		} else if (arg === "--color") {
			color = "always";
		} else if (arg === "--no-color") {
			color = "never";
		}
	}
	return {
		format,
		explicitFormat,
		color,
		isTTY: context.stdout.isTTY === true,
	};
}

const CLI_COMMANDS = new Set([
	"issue",
	"attachments",
	"search",
	"create",
	"update",
	"transitions",
	"status",
	"config",
	"comments",
]);

const CLI_OPTIONS_WITH_VALUES = new Set([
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
]);

function hasCommand(args: string[]): boolean {
	return getCliCommand(args) !== undefined;
}

/** Return the command token after skipping option values. */
export function getCliCommand(args: string[]): string | undefined {
	return getPositionalArguments(args).find((arg) => CLI_COMMANDS.has(arg));
}

function isBareConfigInvocation(args: string[]): boolean {
	const positional = getPositionalArguments(args);
	return (
		positional[0] === "config" &&
		!["show", "check"].includes(positional[1] ?? "")
	);
}

function getPositionalArguments(args: string[]): string[] {
	const positional: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (CLI_OPTIONS_WITH_VALUES.has(arg)) {
			index += 1;
			continue;
		}
		if (
			[...CLI_OPTIONS_WITH_VALUES].some((option) =>
				arg.startsWith(`${option}=`),
			)
		) {
			continue;
		}
		if (!arg.startsWith("-")) positional.push(arg);
	}
	return positional;
}

export type FormatCliErrorOptions = {
	isTTY?: boolean;
	color?: ColorMode | boolean;
	format?: OutputFormat;
};

export function formatCliError(
	error: unknown,
	options: FormatCliErrorOptions = {},
): string {
	const message =
		error instanceof CommanderError
			? error.message
			: error instanceof TrackerApiError
				? error.message
				: error instanceof Error
					? error.message
					: String(error);
	const safeMessage = escapeTerminalText(String(redactSecrets(message)));
	const colorMode = options.color ?? "auto";
	const color =
		options.format === "json"
			? false
			: colorMode === true ||
				colorMode === "always" ||
				(colorMode === "auto" && options.isTTY === true);
	return color ? `\u001b[31m${safeMessage}\u001b[39m` : safeMessage;
}

export function getCliExitCode(error: unknown): number {
	if (error instanceof CommanderError) {
		return error.exitCode;
	}

	return error instanceof CliError ? error.exitCode : 1;
}
