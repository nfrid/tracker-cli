#!/usr/bin/env bun
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { getIssue } from "../index.ts";
import { getIntegrationPolicy, type IntegrationEnvironment } from "./policy.ts";

export type IntegrationOutput = {
	write(value: string): unknown;
};

export type IntegrationProbeDependencies = {
	environment?: IntegrationEnvironment;
	stdout?: IntegrationOutput;
	stderr?: IntegrationOutput;
	readIssue?: (issue: string) => Promise<unknown>;
};

async function readTrackerIssue(
	issue: string,
	environment: IntegrationEnvironment,
): Promise<unknown> {
	const config = validateTrackerConfig(
		resolveTrackerConfig({ env: environment }).config,
	);
	return getIssue(issue, { config, fields: ["summary"] });
}

/**
 * Run one credential-gated, read-only issue probe. No network request is made
 * unless integration is explicitly enabled and an issue key is supplied.
 */
export async function runIntegrationProbe(
	dependencies: IntegrationProbeDependencies = {},
): Promise<number> {
	const environment = dependencies.environment ?? Bun.env;
	const stdout = dependencies.stdout ?? process.stdout;
	const stderr = dependencies.stderr ?? process.stderr;
	const policy = getIntegrationPolicy(environment);
	if (!policy.enabled) {
		stdout.write(`Tracker integration: ${policy.reason}.\n`);
		stdout.write("No live HTTP requests will run.\n");
		return 0;
	}

	const issue = environment.TRACKER_INTEGRATION_ISSUE?.trim();
	if (!issue) {
		stdout.write(
			"Tracker integration: skipped (TRACKER_INTEGRATION_ISSUE is not set; no live HTTP requests will run).\n",
		);
		return 0;
	}

	try {
		const readIssue =
			dependencies.readIssue ??
			((key: string) => readTrackerIssue(key, environment));
		await readIssue(issue);
		stdout.write("Tracker integration: read-only issue probe passed.\n");
		return 0;
	} catch {
		// Do not echo API/configuration details: they may contain credentials.
		stderr.write("Tracker integration: read-only issue probe failed.\n");
		return 1;
	}
}

if (import.meta.main) {
	const exitCode = await runIntegrationProbe();
	if (exitCode !== 0) process.exitCode = exitCode;
}
