#!/usr/bin/env bun

import { writeCliJsonError } from "./cli/errors.ts";
import { formatCliError, getCliExitCode, isJsonMode, runCli } from "./cli.ts";
import type { CommandContext } from "./commands/types.ts";
import { loadTrackerEnv } from "./env.ts";
import { CliError } from "./errors.ts";

export async function main(
	args: string[],
	loadEnv: () => Promise<void> = loadTrackerEnv,
	streams: CommandContext = { stdout: process.stdout, stderr: process.stderr },
): Promise<number> {
	const json = isJsonMode(args);
	try {
		if (!isUpdateDryRun(args)) await loadEnv();
	} catch (error) {
		const configError = new CliError(
			"Tracker configuration is invalid",
			1,
			"CONFIG_ERROR",
		);
		if (json) writeCliJsonError(streams, configError);
		else streams.stderr.write(`${formatCliError(error)}\n`);
		return getCliExitCode(configError);
	}
	try {
		await runCli(args, streams);
		return 0;
	} catch (error) {
		if (!json) streams.stderr.write(`${formatCliError(error)}\n`);
		return getCliExitCode(error);
	}
}

function isUpdateDryRun(args: string[]): boolean {
	return (
		args.includes("--dry-run") &&
		args.some((arg) => arg === "update" || arg.startsWith("update="))
	);
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
