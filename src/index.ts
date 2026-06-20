#!/usr/bin/env bun

import { formatCliError, getCliExitCode, runCli } from "./cli.ts";

await loadProjectEnv();

try {
	await runCli(Bun.argv.slice(2));
} catch (error) {
	console.error(formatCliError(error));
	process.exit(getCliExitCode(error));
}

async function loadProjectEnv(): Promise<void> {
	const envFile = Bun.file(new URL("../.env", import.meta.url));

	if (!(await envFile.exists())) {
		return;
	}

	for (const line of (await envFile.text()).split(/\r?\n/)) {
		const match = line.match(
			/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?\s*$/,
		);

		if (!match?.[1] || Bun.env[match[1]] !== undefined) {
			continue;
		}

		Bun.env[match[1]] = parseEnvValue(match[2] ?? "");
	}
}

function parseEnvValue(value: string): string {
	const trimmed = value.trim();
	const quote = trimmed[0];

	if ((quote === '"' || quote === "'") && trimmed.at(-1) === quote) {
		return trimmed.slice(1, -1);
	}

	return trimmed.replace(/\s+#.*$/, "");
}
