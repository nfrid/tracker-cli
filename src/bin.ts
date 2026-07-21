#!/usr/bin/env bun

import { formatCliError, getCliExitCode, runCli } from "./cli.ts";
import { loadTrackerEnv } from "./env.ts";

await loadTrackerEnv();

try {
	await runCli(Bun.argv.slice(2));
} catch (error) {
	console.error(formatCliError(error));
	process.exit(getCliExitCode(error));
}
