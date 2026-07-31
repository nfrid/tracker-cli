import { writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { setIssueStatus } from "../issues/transitions.ts";
import type { Command } from "./types.ts";

export const statusCommand: Command = {
	name: "status",
	description: "Set an issue status through a validated transition.",
	usage:
		"tracker-cli status <issue-key> <target> [--resolution <key>] [--json]",
	async run(args, context) {
		const parsed = parseStatusArgs(args);
		const resolved = resolveTrackerConfig({
			...context.config,
			cli: {
				...context.config?.cli,
				...(parsed.statusMap === undefined
					? {}
					: { statusMap: parsed.statusMap }),
			},
		});
		const config = validateTrackerConfig(resolved.config);
		const response = await setIssueStatus(parsed.issueKey, parsed.target, {
			config,
			...(parsed.resolution === undefined
				? {}
				: { resolution: parsed.resolution }),
		});
		writeCommandOutput(
			context,
			response === undefined ? null : response,
			parsed.json,
		);
	},
};

export type ParsedStatus = {
	issueKey: string;
	target: string;
	resolution?: string;
	statusMap?: string;
	json: boolean;
};

export function parseStatusArgs(args: string[]): ParsedStatus {
	if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
		throw invalidArgument("Status arguments must be strings.");
	}
	let issueKey: string | undefined;
	let target: string | undefined;
	let resolution: string | undefined;
	let statusMap: string | undefined;
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index] as string;
		if (arg === "--json") {
			json = true;
			continue;
		}
		const option =
			readValueOption(arg, "resolution") ?? readValueOption(arg, "status-map");
		if (option !== undefined) {
			const [name, inlineValue] = option;
			const value = inlineValue ?? args[++index];
			if (
				typeof value !== "string" ||
				(inlineValue === undefined && value.startsWith("--"))
			) {
				throw invalidArgument(
					`Missing value for --${name}. Usage: ${statusCommand.usage}`,
				);
			}
			if (name === "resolution") {
				if (resolution !== undefined)
					throw invalidArgument("Resolution may be supplied only once.");
				resolution = value;
			} else {
				if (statusMap !== undefined)
					throw invalidArgument("Status map may be supplied only once.");
				statusMap = value;
			}
			continue;
		}
		if (arg.startsWith("--")) {
			throw invalidArgument(
				`Unexpected argument: ${arg}. Usage: ${statusCommand.usage}`,
			);
		}
		if (issueKey === undefined) issueKey = arg;
		else if (target === undefined) target = arg;
		else
			throw invalidArgument(
				`Unexpected argument: ${arg}. Usage: ${statusCommand.usage}`,
			);
	}

	if (issueKey === undefined || target === undefined) {
		throw new CliError(`Usage: ${statusCommand.usage}`, 1, "INVALID_ARGUMENT");
	}
	return { issueKey, target, resolution, statusMap, json };
}

function readValueOption(
	arg: string,
	name: "resolution" | "status-map",
): [typeof name, string | undefined] | undefined {
	if (arg === `--${name}`) return [name, undefined];
	if (arg.startsWith(`--${name}=`)) return [name, arg.slice(name.length + 3)];
	return undefined;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
