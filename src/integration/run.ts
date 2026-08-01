#!/usr/bin/env bun
import { getIntegrationPolicy } from "./policy.ts";

/** Executable policy probe used by CI and developers before any live suite. */
export function runIntegrationPolicyProbe(): number {
	const policy = getIntegrationPolicy();
	process.stdout.write(`Tracker integration: ${policy.reason}.\n`);
	if (!policy.enabled)
		process.stdout.write("No live HTTP requests will run.\n");
	return 0;
}

if (import.meta.main) runIntegrationPolicyProbe();
