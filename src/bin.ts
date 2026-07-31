#!/usr/bin/env bun

import { formatCliError, getCliExitCode, isJsonMode, runCli } from "./cli.ts";
import { loadTrackerEnv } from "./env.ts";

const args = Bun.argv.slice(2);
const json = isJsonMode(args);

try {
	await loadTrackerEnv();
	await runCli(args);
} catch (error) {
	if (!json) {
		console.error(formatCliError(error));
	}
	process.exit(getCliExitCode(error));
}
