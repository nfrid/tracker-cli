#!/usr/bin/env bun

import { writeCliJsonError } from "./cli/errors.ts";
import {
	formatCliError,
	getCliCommand,
	getCliExitCode,
	isHelpOrVersion,
	isJsonMode,
	runCli,
	validateOutputOptions,
} from "./cli.ts";
import type { CommandContext } from "./commands/types.ts";
import { loadTrackerEnv } from "./env.ts";
import { CliError } from "./errors.ts";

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
	try {
		validateOutputOptions(args);
	} catch (error) {
		if (json) writeCliJsonError(streams, error);
		else
			streams.stderr.write(
				`${formatCliError(error, { ...cliErrorOptions(args, streams), color: "never" })}\n`,
			);
		return getCliExitCode(error);
	}
	try {
		validateCommentsMutationPreflight(args);
	} catch (error) {
		if (json) writeCliJsonError(streams, error);
		else
			streams.stderr.write(
				`${formatCliError(error, { ...cliErrorOptions(args, streams), color: "never" })}\n`,
			);
		return getCliExitCode(error);
	}
	try {
		if (
			!isHelpOrVersion(args) &&
			!isUpdateDryRun(args) &&
			!isCommentsMutationDryRun(args)
		) {
			await loadEnv();
		}
	} catch (error) {
		const configError = new CliError(
			"Tracker configuration is invalid",
			1,
			"CONFIG_ERROR",
		);
		if (json) writeCliJsonError(streams, configError);
		else
			streams.stderr.write(
				`${formatCliError(error, cliErrorOptions(args, streams))}\n`,
			);
		return getCliExitCode(configError);
	}
	try {
		await run(args, streams);
		return 0;
	} catch (error) {
		if (!json)
			streams.stderr.write(
				`${formatCliError(error, cliErrorOptions(args, streams))}\n`,
			);
		return getCliExitCode(error);
	}
}

export function isUpdateDryRun(args: string[]): boolean {
	return getCliCommand(args) === "update" && args.includes("--dry-run");
}

/** Reject a live comments delete before .env loading or any handler work. */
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

function missingDeleteArgument(name: "issue" | "comment-id"): CliError {
	return new CliError(
		`missing required argument '${name}' (comments delete <issue> <comment-id> [options])`,
		1,
		"INVALID_ARGUMENT",
	);
}

/** Skip .env loading only for a genuine comments mutation dry-run flag. */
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
