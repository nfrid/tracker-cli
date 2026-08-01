import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { type Command as CommanderCommand, Option } from "commander";
import { downloadIssueAttachments } from "../attachments/download.ts";
import { normalizeAttachmentFilename } from "../attachments/filenames.ts";
import {
	buildDeleteAttachmentRequest,
	buildListAttachmentsRequest,
	buildUploadAttachmentPlan,
	buildUploadAttachmentRequest,
	buildUploadTemporaryAttachmentPlan,
	buildUploadTemporaryAttachmentRequest,
	deleteAttachment,
	downloadAttachment,
	listAttachments,
	normalizeAttachmentIdentifier,
	uploadAttachment,
	uploadTemporaryAttachment,
} from "../attachments/index.ts";
import { isDefaultRawOutput, writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import type { Command, CommandContext } from "./types.ts";

const OPERATIONS = new Set([
	"list",
	"upload",
	"upload-temp",
	"download",
	"delete",
]);
const ATTACHMENT_VALUE_OPTIONS = new Set([
	"--format",
	"--queue",
	"--board-id",
	"--status-map",
	"--dir",
	"--limit",
	"--file",
	"--filename",
]);

/** Validate attachment options and request identifiers before env loading. */
export function validateAttachmentCliArgs(args: string[]): void {
	const commandIndex = findAttachmentCommandIndex(args);
	if (commandIndex === undefined) return;
	const positional: string[] = [];
	for (let index = commandIndex; index < args.length; index += 1) {
		const arg = args[index];
		if (!arg) continue;
		if (ATTACHMENT_VALUE_OPTIONS.has(arg)) {
			if (args[index + 1] === undefined || args[index + 1]?.startsWith("--")) {
				throw new CliError(`Missing value for ${arg}.`, 1, "INVALID_ARGUMENT");
			}
			index += 1;
			continue;
		}
		if (
			[...ATTACHMENT_VALUE_OPTIONS].some((name) => arg.startsWith(`${name}=`))
		) {
			if (!arg.includes("=") || arg.endsWith("="))
				throw new CliError(
					`Missing value for ${arg.split("=")[0]}.`,
					1,
					"INVALID_ARGUMENT",
				);
			continue;
		}
		if (!arg.startsWith("-")) positional.push(arg);
	}
	const operation = positional[1];
	// --json is intentionally idempotent: root, group, and leaf positions may all set it.
	const allowed =
		operation === "list"
			? ["--limit"]
			: operation === "upload" || operation === "upload-temp"
				? ["--file", "--filename", "--dry-run"]
				: operation === "download"
					? ["--filename", "--dir"]
					: operation === "delete"
						? ["--confirm", "--dry-run"]
						: ["--dir"];
	for (const flag of allowed) {
		const count = args.filter(
			(arg) => arg === flag || arg.startsWith(`${flag}=`),
		).length;
		if (count > 1)
			throw new CliError(
				`${flag} may be supplied only once.`,
				1,
				"INVALID_ARGUMENT",
			);
	}
	if (
		(operation === "upload" ||
			operation === "upload-temp" ||
			operation === "download") &&
		args.some((arg) => arg === "--filename" || arg.startsWith("--filename="))
	) {
		const index = args.findIndex(
			(arg) => arg === "--filename" || arg.startsWith("--filename="),
		);
		const value = args[index]?.startsWith("--filename=")
			? args[index]?.slice(11)
			: args[index + 1];
		if (value === undefined || value.startsWith("--"))
			throw new CliError(
				"Missing value for --filename.",
				1,
				"INVALID_ARGUMENT",
			);
		normalizeAttachmentFilename(value);
	}

	if (!operation) return;
	if (!OPERATIONS.has(operation)) {
		// The one-positional legacy form downloads all attachments for an issue.
		// Keep bare `attachments` as help, but validate its issue before config.
		normalizeAttachmentIdentifier(operation);
		return;
	}
	const operationIndex = args.findIndex(
		(arg, index) => index > commandIndex && arg === operation,
	);
	if (operationIndex < 0) return;
	const parsed = parseOperation(
		stripAttachmentOutputOptions(args.slice(operationIndex)),
		operation,
	);
	try {
		if (parsed.kind === "list") {
			buildListAttachmentsRequest(parsed.issue);
		} else if (parsed.kind === "upload") {
			buildUploadAttachmentRequest(parsed.issue, {
				...(parsed.filename === undefined ? {} : { filename: parsed.filename }),
			});
		} else if (parsed.kind === "upload-temp") {
			buildUploadTemporaryAttachmentRequest({
				...(parsed.filename === undefined ? {} : { filename: parsed.filename }),
			});
		} else if (parsed.kind === "download") {
			// A download may resolve its filename from metadata, but both IDs
			// are always validated before environment loading.
			buildListAttachmentsRequest(parsed.issue);
			buildDeleteAttachmentRequest(parsed.issue, parsed.fileId);
		} else {
			buildDeleteAttachmentRequest(parsed.issue, parsed.fileId);
		}
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new CliError(
			"Attachment identifier is invalid.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}

function findAttachmentCommandIndex(args: string[]): number | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (ATTACHMENT_VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if (
			[...ATTACHMENT_VALUE_OPTIONS].some((name) => arg.startsWith(`${name}=`))
		)
			continue;
		if (arg.startsWith("-")) continue;
		return arg === "attachments" ? index : undefined;
	}
	return undefined;
}

function stripAttachmentOutputOptions(args: string[]): string[] {
	const result: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--format") {
			index += 1;
			continue;
		}
		if (
			arg?.startsWith("--format=") ||
			arg === "--color" ||
			arg === "--no-color"
		)
			continue;
		if (arg !== undefined) result.push(arg);
	}
	return result;
}

export function registerAttachmentsCommands(
	program: CommanderCommand,
	context: CommandContext,
): void {
	const group = program
		.command("attachments [issue-key]")
		.description(attachmentsCommand.description);
	addAttachmentOutputOptions(group);
	group
		.option(
			"--dir <path>",
			"directory to write files into; defaults to a temp dir",
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string | undefined,
				options: { dir?: string; json?: boolean },
				command: CommanderCommand,
			) => {
				if (issue === undefined) {
					context.stdout.write(group.helpInformation());
					return;
				}
				await attachmentsCommand.run(
					[
						issue,
						...(options.dir === undefined ? [] : ["--dir", options.dir]),
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
	const list = group
		.command("list <issue>")
		.description("List official issue attachments.");
	addAttachmentOutputOptions(list);
	list
		.option("--limit <n>", "maximum number of attachments (1-1000)")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issue: string,
				options: { limit?: string; json?: boolean },
				command: CommanderCommand,
			) => {
				await attachmentsCommand.run(
					[
						"list",
						issue,
						...(options.limit === undefined ? [] : ["--limit", options.limit]),
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
	const upload = group
		.command("upload <issue>")
		.description("Upload one file to an issue.");
	addAttachmentOutputOptions(upload);
	upload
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
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
	const temporary = group
		.command("upload-temp")
		.description("Upload one file to the temporary attachment endpoint.");
	addAttachmentOutputOptions(temporary);
	temporary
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
				await attachmentsCommand.run(
					[
						"upload-temp",
						"--file",
						options.file,
						...(options.filename === undefined
							? []
							: ["--filename", options.filename]),
						...(options.dryRun ? ["--dry-run"] : []),
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
	const download = group
		.command("download <issue> <file-id>")
		.description("Download one official issue attachment.");
	addAttachmentOutputOptions(download);
	download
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
				await attachmentsCommand.run(
					[
						"download",
						issue,
						fileId,
						...(options.filename === undefined
							? []
							: ["--filename", options.filename]),
						...(options.dir === undefined ? [] : ["--dir", options.dir]),
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
	const remove = group
		.command("delete <issue> <file-id>")
		.description("Delete one official issue attachment.");
	addAttachmentOutputOptions(remove);
	remove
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
				await attachmentsCommand.run(
					[
						"delete",
						issue,
						fileId,
						...(options.confirm ? ["--confirm"] : []),
						...(options.dryRun ? ["--dry-run"] : []),
						...(attachmentJson(options, command) ? ["--json"] : []),
					],
					context,
				);
			},
		);
}

function addAttachmentOutputOptions(command: CommanderCommand): void {
	command.addOption(new Option("--format <format>", "output format"));
	command.addOption(new Option("--color", "force colored output"));
	command.addOption(new Option("--no-color", "disable colored output"));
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

export const attachmentsCommand: Command = {
	name: "attachments",
	description: "List, upload, download, or delete Tracker attachments.",
	usage: "tracker-cli attachments <issue-key> | <operation> [options]",
	async run(args, context) {
		const operation = args[0];
		if (operation === undefined || !OPERATIONS.has(operation)) {
			await runLegacy(args, context);
			return;
		}
		const parsed = parseOperation(args, operation);
		if (parsed.kind === "list") {
			const config = loadConfig(context);
			const result = await listAttachments(parsed.issue, {
				config,
				limit: parsed.limit,
			});
			writeCommandOutput(context, result, parsed.json);
			return;
		}
		if (parsed.kind === "upload" || parsed.kind === "upload-temp") {
			const file = await validateUploadFile(parsed.file);
			const filename = parsed.filename ?? defaultFilename(parsed.file);
			if (parsed.dryRun) {
				const plan =
					parsed.kind === "upload"
						? buildUploadAttachmentPlan(parsed.issue, {
								...(parsed.filename === undefined
									? {}
									: { filename: parsed.filename }),
								multipartName: filename,
								size: file.size,
								type: file.type || undefined,
							})
						: buildUploadTemporaryAttachmentPlan({
								...(parsed.filename === undefined
									? {}
									: { filename: parsed.filename }),
								multipartName: filename,
								size: file.size,
								type: file.type || undefined,
							});
				writeCommandOutput(context, plan, parsed.json);
				return;
			}
			const config = loadConfig(context);
			const result =
				parsed.kind === "upload"
					? parsed.filename === undefined
						? await uploadAttachment(parsed.issue, Bun.file(parsed.file), {
								config,
								multipartName: filename,
							})
						: await uploadAttachment(parsed.issue, Bun.file(parsed.file), {
								config,
								filename,
							})
					: parsed.filename === undefined
						? await uploadTemporaryAttachment(Bun.file(parsed.file), {
								config,
								multipartName: filename,
							})
						: await uploadTemporaryAttachment(Bun.file(parsed.file), {
								config,
								filename,
							});
			writeCommandOutput(context, result, parsed.json);
			return;
		}
		if (parsed.kind === "download") {
			const config = loadConfig(context);
			const result = await downloadAttachment(parsed.issue, parsed.fileId, {
				config,
				filename: parsed.filename,
				dir: parsed.dir,
			});
			writeCommandOutput(context, result, parsed.json);
			return;
		}
		if (parsed.dryRun) {
			writeCommandOutput(
				context,
				buildDeleteAttachmentRequest(parsed.issue, parsed.fileId),
				parsed.json,
			);
			return;
		}
		const config = loadConfig(context);
		await deleteAttachment(parsed.issue, parsed.fileId, { config });
		writeCommandOutput(context, null, parsed.json);
	},
};

async function runLegacy(
	args: string[],
	context: Parameters<Command["run"]>[1],
): Promise<void> {
	const parsed = parseLegacyArgs(args);
	const config = loadConfig(context);
	const result = await downloadIssueAttachments(parsed.issueKey, {
		dir: parsed.dir,
		config,
	});
	if (!result && isDefaultRawOutput(context, parsed.json)) {
		context.stdout.write("No attachment links found.\n");
		return;
	}
	writeCommandOutput(context, result, parsed.json);
}

type ParsedOperation =
	| { kind: "list"; issue: string; limit?: number; json: boolean }
	| {
			kind: "upload";
			issue: string;
			file: string;
			filename?: string;
			dryRun: boolean;
			json: boolean;
	  }
	| {
			kind: "upload-temp";
			file: string;
			filename?: string;
			dryRun: boolean;
			json: boolean;
	  }
	| {
			kind: "download";
			issue: string;
			fileId: string;
			filename?: string;
			dir?: string;
			json: boolean;
	  }
	| {
			kind: "delete";
			issue: string;
			fileId: string;
			confirm: boolean;
			dryRun: boolean;
			json: boolean;
	  };

function parseOperation(args: string[], operation: string): ParsedOperation {
	const positional: string[] = [];
	let file: string | undefined;
	let filename: string | undefined;
	let dir: string | undefined;
	let limit: number | undefined;
	let json = false;
	let dryRun = false;
	let confirm = false;
	for (let index = 1; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--dry-run") {
			dryRun = true;
			continue;
		}
		if (arg === "--confirm") {
			confirm = true;
			continue;
		}
		const value = readOption(args, index);
		if (value) {
			if (value.name === "--file") file = value.value;
			else if (value.name === "--filename") filename = value.value;
			else if (value.name === "--dir") dir = value.value;
			else if (value.name === "--limit") limit = parseLimit(value.value);
			else throw unexpected(arg);
			index = value.nextIndex;
			continue;
		}
		if (arg.startsWith("--")) throw unexpected(arg);
		positional.push(arg);
	}
	if (operation === "list")
		return {
			kind: "list",
			issue: required(positional[0], "issue"),
			limit,
			json,
		};
	if (operation === "upload" || operation === "upload-temp") {
		const issue =
			operation === "upload" ? required(positional[0], "issue") : undefined;
		if (positional.length > (operation === "upload" ? 1 : 0))
			throw unexpected(positional.at(-1) ?? "");
		if (!file) throw missingOption("--file");
		return operation === "upload"
			? {
					kind: "upload",
					issue: issue as string,
					file,
					...(filename === undefined
						? {}
						: { filename: normalizeAttachmentFilename(filename) }),
					dryRun,
					json,
				}
			: {
					kind: "upload-temp",
					file,
					...(filename === undefined
						? {}
						: { filename: normalizeAttachmentFilename(filename) }),
					dryRun,
					json,
				};
	}
	if (operation === "download") {
		if (positional.length > 2) throw unexpected(positional.at(-1) ?? "");
		return {
			kind: "download",
			issue: required(positional[0], "issue"),
			fileId: required(positional[1], "file-id"),
			...(filename === undefined
				? {}
				: { filename: normalizeAttachmentFilename(filename) }),
			...(dir === undefined ? {} : { dir }),
			json,
		};
	}
	if (positional.length > 2) throw unexpected(positional.at(-1) ?? "");
	if (!confirm && !dryRun)
		throw new CliError(
			"--confirm is required for live attachment deletion.",
			1,
			"INVALID_ARGUMENT",
		);
	return {
		kind: "delete",
		issue: required(positional[0], "issue"),
		fileId: required(positional[1], "file-id"),
		confirm,
		dryRun,
		json,
	};
}

function parseLegacyArgs(args: string[]): {
	issueKey: string;
	dir?: string;
	json: boolean;
} {
	let issueKey: string | undefined;
	let dir: string | undefined;
	let json = false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--json") {
			json = true;
			continue;
		}
		const value = readOption(args, index);
		if (value?.name === "--dir") {
			dir = value.value;
			index = value.nextIndex;
			continue;
		}
		if (value) throw unexpected(arg ?? "");
		if (!arg || arg.startsWith("--")) throw unexpected(arg ?? "");
		if (issueKey !== undefined) throw unexpected(arg);
		issueKey = arg;
	}
	return { issueKey: required(issueKey, "issue key"), dir, json };
}

function readOption(
	args: string[],
	index: number,
): { name: string; value: string; nextIndex: number } | undefined {
	const arg = args[index];
	if (!arg) return undefined;
	for (const name of ["--file", "--filename", "--dir", "--limit"] as const) {
		if (arg === name) {
			const value = args[index + 1];
			if (!value || value.startsWith("--")) throw missingOption(name);
			return { name, value, nextIndex: index + 1 };
		}
		if (arg.startsWith(`${name}=`)) {
			const value = arg.slice(name.length + 1);
			if (!value) throw missingOption(name);
			return { name, value, nextIndex: index };
		}
	}
	return undefined;
}

async function validateUploadFile(
	path: string,
): Promise<{ size: number; type: string }> {
	try {
		const info = await stat(path);
		if (!info.isFile()) throw new Error();
		if (!Number.isSafeInteger(info.size)) throw new Error();
		return { size: info.size, type: Bun.file(path).type };
	} catch {
		throw new CliError(
			"Attachment --file must resolve to a regular file.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}

function defaultFilename(path: string): string {
	const value = basename(path);
	return value && value !== "." && value !== ".."
		? normalizeAttachmentFilename(value)
		: "attachment";
}
function loadConfig(context: Parameters<Command["run"]>[1]) {
	return validateTrackerConfig(resolveTrackerConfig(context.config).config);
}
function required(value: string | undefined, name: string): string {
	if (!value)
		throw new CliError(
			`Missing ${name}. Usage: ${attachmentsCommand.usage}`,
			1,
			"INVALID_ARGUMENT",
		);
	return value;
}
function missingOption(name: string): CliError {
	return new CliError(`Missing value for ${name}.`, 1, "INVALID_ARGUMENT");
}
function unexpected(value: string): CliError {
	return new CliError(
		`Unexpected argument: ${value}. Usage: ${attachmentsCommand.usage}`,
		1,
		"INVALID_ARGUMENT",
	);
}
function parseLimit(value: string): number {
	const result = Number(value);
	if (!Number.isSafeInteger(result) || result < 1 || result > 1000)
		throw new CliError(
			"Attachment limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	return result;
}
