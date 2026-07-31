import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { listTransitions } from "../issues/transitions.ts";
import type { Command } from "./types.ts";

export const transitionsCommand: Command = {
	name: "transitions",
	description: "List available issue transitions.",
	usage: "tracker-cli transitions <issue-key> [--json]",
	async run(args, context) {
		const parsed = parseTransitionsArgs(args);
		const config = validateTrackerConfig(
			resolveTrackerConfig(context.config).config,
		);
		const response = await listTransitions(parsed.issueKey, { config });
		writeCommandOutput(context, response, parsed.json);
	},
};

export type ParsedTransitions = {
	issueKey: string;
	json: boolean;
};

export function parseTransitionsArgs(args: string[]): ParsedTransitions {
	if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
		throw invalidArgument("Transitions arguments must be strings.");
	}
	let issueKey: string | undefined;
	let json = false;
	for (const arg of args) {
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg.startsWith("--")) {
			throw invalidArgument(
				`Unexpected argument: ${arg}. Usage: ${transitionsCommand.usage}`,
			);
		}
		if (issueKey !== undefined) {
			throw invalidArgument(
				`Unexpected argument: ${arg}. Usage: ${transitionsCommand.usage}`,
			);
		}
		issueKey = arg;
	}
	if (issueKey === undefined) {
		throw new CliError(
			`Missing issue key. Usage: ${transitionsCommand.usage}`,
			1,
			"INVALID_ARGUMENT",
		);
	}
	return { issueKey, json };
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
