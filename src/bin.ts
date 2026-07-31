#!/usr/bin/env bun

import { writeCliJsonError } from "./cli/errors.ts";
import { formatCliError, getCliExitCode, isJsonMode, runCli } from "./cli.ts";
import { loadTrackerEnv } from "./env.ts";

const args = Bun.argv.slice(2);
const json = isJsonMode(args);

try {
	await loadTrackerEnv();
} catch (error) {
	if (json) {
		writeCliJsonError(
			{ stdout: process.stdout, stderr: process.stderr },
			error,
		);
	} else {
		console.error(formatCliError(error));
	}
	process.exit(getCliExitCode(error));
}

try {
	await runCli(args);
} catch (error) {
	if (!json) console.error(formatCliError(error));
	process.exit(getCliExitCode(error));
}
