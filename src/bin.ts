#!/usr/bin/env bun

import { statSync } from "node:fs";
import { writeCliJsonError } from "./cli/errors.ts";
import {
	formatCliError,
	getCliCommand,
	getCliExitCode,
	isHelpOrVersion,
	isJsonMode,
	runCli,
	snapshotCommandContext,
	snapshotContextStreams,
	validateCommanderArgs,
	validateOutputOptions,
} from "./cli.ts";
import { validateAttachmentCliArgs } from "./commands/attachments.ts";
import { validateChecklistCliArgs } from "./commands/checklist.ts";
import {
	parseCommentsAddArgs,
	parseCommentsDeleteArgs,
	parseCommentsEditArgs,
	parseCommentsListArgs,
} from "./commands/comments.ts";
import { parseCreateArgs } from "./commands/create.ts";
import { parseIssueArgs } from "./commands/issue.ts";
import { validateLinksCliArgs } from "./commands/links.ts";
import { parseSearchArgs } from "./commands/search.ts";
import { validateSprintsCliArgs } from "./commands/sprints.ts";
import { parseStatusArgs } from "./commands/status.ts";
import { parseTransitionsArgs } from "./commands/transitions.ts";
import type { CommandContext } from "./commands/types.ts";
import { parseUpdateArgs } from "./commands/update.ts";
import {
	parseWorklogsListArgs,
	parseWorklogsSearchArgs,
} from "./commands/worklogs.ts";
import {
	buildAddCommentRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
} from "./comments/requests.ts";
import { parseStatusMapArgument } from "./config.ts";
import { loadTrackerEnv } from "./env.ts";
import { CliError } from "./errors.ts";
import { buildCreateRequest } from "./issues/create.ts";
import { buildSearchRequest } from "./issues/search.ts";
import {
	normalizeWorkflowIssueKey,
	normalizeWorkflowString,
} from "./issues/transitions.ts";
import { buildUpdateRequest } from "./issues/update.ts";
import {
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "./tracker/identifiers.ts";
import {
	buildAddWorklogRequest,
	buildDeleteWorklogRequest,
	buildEditWorklogRequest,
	buildListWorklogsRequest,
	buildSearchWorklogsRequest,
	readWorklogCommentFile,
} from "./worklogs/index.ts";

export type CliRunner = (
	args: string[],
	streams: CommandContext,
) => Promise<void>;

export async function main(
	args: string[],
	loadEnv: () => Promise<void> = loadTrackerEnv,
	streams: CommandContext = { stdout: process.stdout, stderr: process.stderr },
	run: CliRunner = runCli,
): Promise<number> {
	const json = isJsonMode(args);
	let errorContext: CommandContext | undefined;
	try {
		errorContext = isHelpOrVersion(args)
			? snapshotContextStreams(streams)
			: snapshotCommandContext(streams);
	} catch {
		try {
			errorContext = snapshotContextStreams(streams);
		} catch {
			errorContext = undefined;
		}
	}
	try {
		validateOutputOptions(args);
	} catch (error) {
		if (json && errorContext !== undefined)
			writeCliJsonError(errorContext, error);
		else if (errorContext !== undefined)
			errorContext.stderr.write(
				`${formatCliError(error, { ...cliErrorOptions(args, errorContext), color: "never" })}\n`,
			);
		return getCliExitCode(error);
	}
	try {
		if (
			!isHelpOrVersion(args) &&
			(getCliCommand(args) !== undefined ||
				getPositionalAfterOptions(args).length > 0)
		) {
			await validateCommanderArgs(args);
			validateCommandArguments(args);
			validateMutationPreflight(args);
		}
	} catch (error) {
		if (json && errorContext !== undefined)
			writeCliJsonError(errorContext, error);
		else if (errorContext !== undefined)
			errorContext.stderr.write(
				`${formatCliError(error, { ...cliErrorOptions(args, errorContext), color: "never" })}\n`,
			);
		return getCliExitCode(error);
	}
	try {
		if (shouldLoadEnvironment(args)) {
			await loadEnv();
		}
	} catch (error) {
		const configError = new CliError(
			"Tracker configuration is invalid",
			1,
			"CONFIG_ERROR",
		);
		if (json && errorContext !== undefined)
			writeCliJsonError(errorContext, configError);
		else if (errorContext !== undefined)
			errorContext.stderr.write(
				`${formatCliError(error, cliErrorOptions(args, errorContext))}\n`,
			);
		return getCliExitCode(configError);
	}
	try {
		await run(args, streams);
		return 0;
	} catch (error) {
		if (!json && errorContext !== undefined)
			errorContext.stderr.write(
				`${formatCliError(error, cliErrorOptions(args, errorContext))}\n`,
			);
		return getCliExitCode(error);
	}
}

function shouldLoadEnvironment(args: string[]): boolean {
	if (args.length === 0) return false;
	if (isHelpOrVersion(args) || isMutationDryRun(args)) return false;
	if (isAttachmentsGroupInvocation(args)) return false;
	if (isCommentsGroupInvocation(args)) return false;
	if (isWorklogsGroupInvocation(args)) return false;
	if (isLinksGroupInvocation(args)) return false;
	if (isChecklistGroupInvocation(args)) return false;
	if (isSprintsGroupInvocation(args)) return false;
	const positional = getPositionalAfterOptions(args);
	if (
		positional[0] === "config" &&
		!["show", "check"].includes(positional[1] ?? "")
	)
		return false;
	return getCliCommand(args) !== undefined;
}

/** Parse command-specific arguments before loading credentials. */
function validateCommandArguments(args: string[]): void {
	const command = getCliCommand(args);
	if (command === undefined) return;
	const index = findCommandIndex(args, command);
	if (index === undefined) return;
	const tail = stripCommandOutputOptions(args.slice(index + 1));
	if (command === "issue") {
		const parsed = parseIssueArgs(tail);
		validateOpaqueCliIdentifier(parsed.issueKey, "Issue key");
	} else if (command === "create") {
		const parsed = parseCreateArgs(tail);
		const input = {
			...parsed.input,
			...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
		};
		try {
			buildCreateRequest(input);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "CONFIG_ERROR")
				throw error;
			// A missing queue is the only configuration-dependent create rule.
			// A safe placeholder keeps all other request validation pre-config.
			buildCreateRequest(input, { defaultQueue: "__preflight_queue__" });
		}
	} else if (command === "update") {
		const parsed = parseUpdateArgs(tail);
		buildUpdateRequest(parsed.issueKey, {
			...parsed.input,
			...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
		});
	} else if (command === "search") {
		const parsed = parseSearchArgs(tail);
		try {
			buildSearchRequest({
				...parsed.input,
				...(parsed.queue === undefined ? {} : { queue: parsed.queue }),
			});
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "CONFIG_ERROR")
				throw error;
			// Structured search requires a queue; validate the remaining syntax
			// without consulting environment or project configuration.
			buildSearchRequest({
				...parsed.input,
				queue: "__preflight_queue__",
			});
		}
	} else if (command === "status") {
		const parsed = parseStatusArgs(tail);
		for (const statusMap of readOptionValues(args, "--status-map"))
			parseStatusMapArgument(statusMap);
		validateOpaqueCliIdentifier(parsed.issueKey, "Issue key");
		normalizeWorkflowString(parsed.target, "Status target");
		if (parsed.resolution !== undefined)
			normalizeWorkflowString(parsed.resolution, "Resolution key");
	} else if (command === "transitions") {
		const parsed = parseTransitionsArgs(tail);
		validateOpaqueCliIdentifier(parsed.issueKey, "Issue key");
		normalizeWorkflowIssueKey(parsed.issueKey);
	} else if (command === "comments") validateCommentsArgs(tail);
	else if (command === "worklogs") validateWorklogsArgs(tail);
}

function validateCommentsArgs(args: string[]): void {
	const operation = args[0];
	if (operation === undefined) return;
	const tail = args.slice(1);
	if (operation === "list") {
		const parsed = parseCommentsListArgs(tail);
		// The parser validates option semantics; the builder validates the
		// opaque issue identifier without resolving configuration.
		buildListCommentsRequest(parsed.issue, {
			expand: parsed.expand,
			id: parsed.id,
			perPage: 50,
		});
	} else if (operation === "add") {
		const parsed = parseCommentsAddArgs(tail);
		buildAddCommentRequest(parsed.issue, parsed.input);
	} else if (operation === "edit") {
		const parsed = parseCommentsEditArgs(tail);
		buildEditCommentRequest(parsed.issue, parsed.commentId, parsed.input);
	} else if (operation === "delete") {
		const parsed = parseCommentsDeleteArgs(tail);
		buildDeleteCommentRequest(parsed.issue, parsed.commentId);
	}
}

function validateWorklogsArgs(args: string[]): void {
	const operation = args[0];
	if (operation === "list") {
		const parsed = parseWorklogsListArgs(args.slice(1));
		buildListWorklogsRequest(parsed.issue);
	} else if (operation === "search") {
		const parsed = parseWorklogsSearchArgs(args.slice(1));
		buildSearchWorklogsRequest(parsed.input);
	}
}

function stripCommandOutputOptions(args: string[]): string[] {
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

function validateOpaqueCliIdentifier(value: string, label: string): void {
	try {
		normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError)
			throw new CliError(`${label} is invalid.`, 1, "INVALID_ARGUMENT");
		throw error;
	}
}

function findCommandIndex(args: string[], command: string): number | undefined {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (PRE_FLIGHT_VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if (
			[...PRE_FLIGHT_VALUE_OPTIONS].some((option) =>
				arg.startsWith(`${option}=`),
			)
		)
			continue;
		if (arg === command) return index;
	}
	return undefined;
}

export function isUpdateDryRun(args: string[]): boolean {
	return getCliCommand(args) === "update" && args.includes("--dry-run");
}

/** Bare attachments is a help invocation and must not resolve configuration. */
export function isAttachmentsGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "attachments") return false;
	return getPositionalAfterOptions(args).length === 1;
}

/** Bare comments is a help invocation and must not resolve configuration. */
export function isCommentsGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "comments") return false;
	return getPositionalAfterOptions(args).length === 1;
}

export function isWorklogsGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "worklogs") return false;
	return getPositionalAfterOptions(args).length === 1;
}

/** Bare checklist is a help invocation and must not resolve configuration. */
export function isChecklistGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "checklist") return false;
	return getPositionalAfterOptions(args).length === 1;
}

/** Bare links is a help invocation and must not resolve configuration. */
export function isLinksGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "links") return false;
	return getPositionalAfterOptions(args).length === 1;
}

/** Bare sprints is a help invocation and must not resolve configuration. */
export function isSprintsGroupInvocation(args: string[]): boolean {
	if (getCliCommand(args) !== "sprints") return false;
	return getPositionalAfterOptions(args).length === 1;
}

/** Resource mutation definitions used by preflight and future resource commands. */
export const RESOURCE_MUTATION_TABLE = {
	comments: new Set(["add", "edit", "delete"]),
	attachments: new Set(["upload", "upload-temp", "delete"]),
	worklogs: new Set(["add", "edit", "delete"]),
	checklist: new Set(["add", "edit", "delete", "clear"]),
	sprints: new Set(["replace", "clear"]),
} as const;

/** Reject malformed or unconfirmed mutations before .env loading or handlers. */
export function validateMutationPreflight(args: string[]): void {
	if (isHelpOrVersion(args)) return;
	validateAttachmentCliArgs(args);
	validateChecklistCliArgs(args);
	validateLinksCliArgs(args);
	validateSprintsCliArgs(args);
	const command = getCliCommand(args);
	if (command === "worklogs") {
		validateWorklogsMutationPreflight(args);
		return;
	}
	if (command === "comments") {
		validateCommentsMutationPreflight(args);
		return;
	}
	if (command !== "attachments") return;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (
		operation !== "upload" &&
		operation !== "upload-temp" &&
		operation !== "delete"
	)
		return;
	if (operation === "upload" && positional[2] === undefined) {
		throw missingAttachmentArgument("issue");
	}
	if (operation === "delete") {
		if (positional[2] === undefined) throw missingAttachmentArgument("issue");
		if (positional[3] === undefined) throw missingAttachmentArgument("file-id");
		const confirmCount = countStandaloneFlag(args, "--confirm");
		const dryRunCount = countStandaloneFlag(args, "--dry-run");
		if (confirmCount > 1)
			throw new CliError(
				"--confirm may be supplied only once.",
				1,
				"INVALID_ARGUMENT",
			);
		if (dryRunCount > 1)
			throw new CliError(
				"--dry-run may be supplied only once.",
				1,
				"INVALID_ARGUMENT",
			);
		if (confirmCount === 0 && dryRunCount === 0) {
			throw new CliError(
				"--confirm is required for live attachment deletion.",
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	if (
		(operation === "upload" || operation === "upload-temp") &&
		!hasOptionValue(args, "--file")
	) {
		throw new CliError("Missing value for --file.", 1, "INVALID_ARGUMENT");
	}
	if (operation === "upload" || operation === "upload-temp") {
		const file = readOptionValue(args, "--file");
		try {
			if (!file || !statSync(file).isFile()) throw new Error();
		} catch {
			throw new CliError(
				"Attachment --file must resolve to a regular file.",
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
}

/** Reject worklog deletion hazards and mutation option conflicts before env loading. */
export function validateWorklogsMutationPreflight(args: string[]): void {
	if (isHelpOrVersion(args) || getCliCommand(args) !== "worklogs") return;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (!RESOURCE_MUTATION_TABLE.worklogs.has(operation as never)) return;
	for (const option of [
		"--limit",
		"--created-by",
		"--from",
		"--to",
		"--start",
		"--duration",
		"--comment",
		"--comment-file",
	]) {
		if (countOptionOccurrences(args, option) > 1) {
			throw new CliError(
				`${option} may be supplied only once.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	for (const option of ["--confirm", "--dry-run"]) {
		if (countStandaloneFlag(args, option) > 1) {
			throw new CliError(
				`${option} may be supplied only once.`,
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	if (
		(operation === "add" || operation === "edit") &&
		args.some((arg) => arg === "--comment" || arg.startsWith("--comment=")) &&
		args.some(
			(arg) => arg === "--comment-file" || arg.startsWith("--comment-file="),
		)
	) {
		throw new CliError(
			"--comment and --comment-file cannot be used together.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (operation === "add" || operation === "edit") {
		const positionalCount = operation === "add" ? 3 : 4;
		if (positional[2] === undefined) {
			throw missingWorklogMutationArgument("issue", operation);
		}
		if (operation === "edit" && positional[3] === undefined) {
			throw missingWorklogMutationArgument("record-id", operation);
		}
		if (positional.length > positionalCount) {
			throw new CliError(
				"Unexpected worklog mutation argument.",
				1,
				"INVALID_ARGUMENT",
			);
		}
		if (operation === "add") validateRequiredOptionValue(args, "--start");
		validateRequiredOptionValue(args, "--duration");
		validateOptionalWorklogValue(args, "--comment", true);
		validateOptionalWorklogValue(args, "--comment-file", false);
	}
	if (operation === "delete") {
		if (positional[2] === undefined) throw missingWorklogArgument("issue");
		if (positional[3] === undefined) throw missingWorklogArgument("record-id");
		if (positional.length > 4) {
			throw new CliError(
				"Unexpected worklog delete argument.",
				1,
				"INVALID_ARGUMENT",
			);
		}
		const confirmCount = countStandaloneFlag(args, "--confirm");
		const dryRunCount = countStandaloneFlag(args, "--dry-run");
		if (confirmCount === 0 && dryRunCount === 0) {
			throw new CliError(
				"--confirm is required for live worklog deletion.",
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	validateWorklogMutationRequest(args, operation as string, positional);
}

function validateWorklogMutationRequest(
	args: string[],
	operation: string,
	positional: string[],
): void {
	const issue = positional[2] as string;
	if (operation === "delete") {
		buildDeleteWorklogRequest(issue, positional[3] as string);
		return;
	}
	const duration = readOptionValue(args, "--duration") as string;
	const comment =
		countOptionOccurrences(args, "--comment") > 0
			? { comment: readOptionValue(args, "--comment") as string }
			: countOptionOccurrences(args, "--comment-file") > 0
				? {
						comment: readWorklogCommentFile(
							readOptionValue(args, "--comment-file") as string,
						),
					}
				: {};
	if (operation === "add") {
		buildAddWorklogRequest(issue, {
			start: readOptionValue(args, "--start") as string,
			duration,
			...comment,
		});
		return;
	}
	buildEditWorklogRequest(positional[2] as string, positional[3] as string, {
		duration,
		...comment,
	});
}

function missingWorklogArgument(name: "issue" | "record-id"): CliError {
	return new CliError(
		`missing required argument '${name}' (worklogs delete <issue> <record-id> [options])`,
		1,
		"INVALID_ARGUMENT",
	);
}

function missingWorklogMutationArgument(
	name: "issue" | "record-id",
	operation: "add" | "edit",
): CliError {
	return new CliError(
		`missing required argument '${name}' (worklogs ${operation} ...)`,
		1,
		"INVALID_ARGUMENT",
	);
}

function validateRequiredOptionValue(args: string[], option: string): void {
	if (countOptionOccurrences(args, option) === 0) {
		throw new CliError(`Missing value for ${option}.`, 1, "INVALID_ARGUMENT");
	}
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === option) {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new CliError(
					`Missing value for ${option}.`,
					1,
					"INVALID_ARGUMENT",
				);
			}
			index += 1;
			continue;
		}
		if (arg?.startsWith(`${option}=`) && arg.length === option.length + 1) {
			throw new CliError(`Missing value for ${option}.`, 1, "INVALID_ARGUMENT");
		}
	}
}

function validateOptionalWorklogValue(
	args: string[],
	option: string,
	allowEmptyInline: boolean,
): void {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === option) {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new CliError(
					`Missing value for ${option}.`,
					1,
					"INVALID_ARGUMENT",
				);
			}
			index += 1;
			continue;
		}
		if (
			arg?.startsWith(`${option}=`) &&
			!allowEmptyInline &&
			arg.length === option.length + 1
		) {
			throw new CliError(`Missing value for ${option}.`, 1, "INVALID_ARGUMENT");
		}
	}
}

/** Backwards-compatible comments-only preflight export. */
export function validateCommentsMutationPreflight(args: string[]): void {
	if (isHelpOrVersion(args) || getCliCommand(args) !== "comments") return;
	const positional = getPositionalAfterOptions(args);
	if (positional[1] !== "delete") return;
	if (positional[2] === undefined) {
		throw missingDeleteArgument("issue");
	}
	if (positional[3] === undefined) {
		throw missingDeleteArgument("comment-id");
	}
	const confirmCount = countStandaloneFlag(args, "--confirm");
	const dryRunCount = countStandaloneFlag(args, "--dry-run");
	if (confirmCount > 1) {
		throw new CliError(
			"--confirm may be supplied only once.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (dryRunCount > 1) {
		throw new CliError(
			"--dry-run may be supplied only once.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (confirmCount === 0 && dryRunCount === 0) {
		throw new CliError(
			"--confirm is required for live comment deletion.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}

function missingAttachmentArgument(name: "issue" | "file-id"): CliError {
	return new CliError(
		`missing required argument '${name}' (attachments operation arguments)`,
		1,
		"INVALID_ARGUMENT",
	);
}

function readOptionValues(args: string[], name: string): string[] {
	const values: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === name) {
			const value = args[index + 1];
			if (value !== undefined) values.push(value);
			index += 1;
		} else if (arg?.startsWith(`${name}=`)) {
			values.push(arg.slice(name.length + 1));
		}
	}
	return values;
}

function readOptionValue(args: string[], name: string): string | undefined {
	return readOptionValues(args, name)[0];
}

function hasOptionValue(args: string[], name: string): boolean {
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === name)
			return (
				args[index + 1] !== undefined && !args[index + 1]?.startsWith("--")
			);
		if (arg?.startsWith(`${name}=`)) return arg.length > name.length + 1;
	}
	return false;
}

function missingDeleteArgument(name: "issue" | "comment-id"): CliError {
	return new CliError(
		`missing required argument '${name}' (comments delete <issue> <comment-id> [options])`,
		1,
		"INVALID_ARGUMENT",
	);
}

/** Skip .env loading only for a genuine resource mutation dry-run flag. */
export function isCreateDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "create") return false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (PRE_FLIGHT_VALUE_OPTIONS.has(arg)) {
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			PRE_FLIGHT_VALUE_OPTIONS.has(arg.slice(0, arg.indexOf("=")))
		)
			continue;
		if (arg === "--dry-run") return true;
	}
	return false;
}

export function isMutationDryRun(args: string[]): boolean {
	if (isCreateDryRun(args)) return true;
	if (isUpdateDryRun(args)) return true;
	if (isCommentsMutationDryRun(args)) return true;
	if (isWorklogsMutationDryRun(args)) return true;
	if (isLinksMutationDryRun(args)) return true;
	if (isChecklistMutationDryRun(args)) return true;
	if (isSprintsMutationDryRun(args)) return true;
	if (getCliCommand(args) !== "attachments") return false;
	const positional = getPositionalAfterOptions(args);
	if (!RESOURCE_MUTATION_TABLE.attachments.has(positional[1] as never))
		return false;
	return hasStandaloneFlag(args, "--dry-run");
}

export function isAttachmentsMutationDryRun(args: string[]): boolean {
	return getCliCommand(args) === "attachments" && isMutationDryRun(args);
}

/** Recognize only a genuine checklist mutation dry-run flag. */
export function isChecklistMutationDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "checklist") return false;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (!["add", "edit", "delete", "clear"].includes(operation ?? ""))
		return false;
	return hasStandaloneFlag(args, "--dry-run");
}

/** Recognize only a genuine sprints mutation dry-run flag. */
export function isSprintsMutationDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "sprints") return false;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (operation !== "replace" && operation !== "clear") return false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (PRE_FLIGHT_VALUE_OPTIONS.has(arg)) {
			if (args[index + 1] === "--dry-run") return false;
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			PRE_FLIGHT_VALUE_OPTIONS.has(arg.slice(0, arg.indexOf("=")))
		)
			continue;
		if (arg === "--dry-run") return true;
	}
	return false;
}

/** Recognize only a genuine links mutation dry-run flag. */
export function isLinksMutationDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "links") return false;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (operation !== "add" && operation !== "delete") return false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (PRE_FLIGHT_VALUE_OPTIONS.has(arg)) {
			if (args[index + 1] === "--dry-run") return false;
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			PRE_FLIGHT_VALUE_OPTIONS.has(arg.slice(0, arg.indexOf("=")))
		)
			continue;
		if (arg === "--dry-run") return true;
	}
	return false;
}

/** Recognize only a genuine worklog mutation dry-run flag. */
export function isWorklogsMutationDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "worklogs") return false;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (!RESOURCE_MUTATION_TABLE.worklogs.has(operation as never)) return false;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (PRE_FLIGHT_VALUE_OPTIONS.has(arg)) {
			if (args[index + 1] === "--dry-run") return false;
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			PRE_FLIGHT_VALUE_OPTIONS.has(arg.slice(0, arg.indexOf("=")))
		)
			continue;
		if (arg === "--dry-run") return true;
	}
	return false;
}

/** Preserve the Phase 10 public alias and its exact argument semantics. */
export function isCommentsMutationDryRun(args: string[]): boolean {
	if (getCliCommand(args) !== "comments") return false;
	const positional = getPositionalAfterOptions(args);
	const operation = positional[1];
	if (operation !== "add" && operation !== "edit" && operation !== "delete") {
		return false;
	}
	const valueOptions = PRE_FLIGHT_VALUE_OPTIONS;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (valueOptions.has(arg)) {
			const value = args[index + 1];
			if (value === "--dry-run") return false;
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			valueOptions.has(arg.slice(0, arg.indexOf("=")))
		) {
			continue;
		}
		if (arg === "--dry-run") return true;
	}
	return false;
}

function hasStandaloneFlag(args: string[], target: string): boolean {
	return countStandaloneFlag(args, target) > 0;
}

function countOptionOccurrences(args: string[], target: string): number {
	let count = 0;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === target) {
			count += 1;
			index += 1;
			continue;
		}
		if (arg?.startsWith(`${target}=`)) count += 1;
	}
	return count;
}

function countStandaloneFlag(args: string[], target: string): number {
	const valueOptions = PRE_FLIGHT_VALUE_OPTIONS;
	let count = 0;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (valueOptions.has(arg)) {
			index += 1;
			continue;
		}
		if (
			arg.startsWith("--") &&
			valueOptions.has(arg.slice(0, arg.indexOf("=")))
		) {
			continue;
		}
		if (arg === target) count += 1;
	}
	return count;
}

const PRE_FLIGHT_VALUE_OPTIONS = new Set([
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
	"--deadline",
	"--deadline-type",
]);

function getPositionalAfterOptions(args: string[]): string[] {
	const positional: string[] = [];
	const valueOptions = PRE_FLIGHT_VALUE_OPTIONS;
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) continue;
		if (valueOptions.has(arg)) {
			index += 1;
			continue;
		}
		if (arg.startsWith("--")) continue;
		positional.push(arg);
	}
	return positional;
}

function cliErrorOptions(
	args: string[],
	streams: CommandContext,
): Parameters<typeof formatCliError>[1] {
	const formatArg = args.find(
		(arg) => arg === "--format" || arg.startsWith("--format="),
	);
	const format =
		formatArg === undefined
			? undefined
			: formatArg === "--format"
				? args[args.indexOf(formatArg) + 1]
				: formatArg.slice("--format=".length);
	const colorCount = args.filter((arg) => arg === "--color").length;
	const noColorCount = args.filter((arg) => arg === "--no-color").length;
	const invalidColor =
		(colorCount > 0 && noColorCount > 0) || colorCount > 1 || noColorCount > 1;
	return {
		isTTY: streams.stderr.isTTY === true,
		color: invalidColor
			? "never"
			: colorCount > 0
				? "always"
				: noColorCount > 0
					? "never"
					: "auto",
		environment: streams.config?.env,
		format:
			format === "json" ||
			format === "pretty" ||
			format === "table" ||
			format === "auto"
				? format
				: undefined,
	};
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
