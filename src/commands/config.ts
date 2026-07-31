import { writeCommandOutput } from "../cli/output.ts";
import {
	type ResolvedTrackerConfig,
	resolveTrackerConfig,
	type TrackerCliConfig,
	validateTrackerConfig,
} from "../config.ts";
import { CliError } from "../errors.ts";
import type { Command } from "./types.ts";

export type CredentialStatus = "configured" | "missing";

export type SanitizedConfig = {
	projectPath: string | null;
	config: {
		baseUrl: string;
		authType: "oauth" | "iam";
		queue?: string;
		boardId?: number;
		statusMap: Record<string, string>;
	};
	sources: ResolvedTrackerConfig["sources"];
	credentials: {
		token: CredentialStatus;
		orgId: CredentialStatus;
		cloudOrgId: CredentialStatus;
	};
};

export const configCommand: Command = {
	name: "config",
	description: "Inspect and validate Tracker configuration.",
	usage:
		"tracker-cli config <show|check> [--queue <queue>] [--board-id <id>] [--status-map <json>] [--json]",
	run(args, context) {
		const parsed = parseConfigArgs(args);
		const inherited = context.config?.cli ?? {};
		const resolved = resolveTrackerConfig({
			cwd: context.config?.cwd,
			env: context.config?.env,
			cli: { ...inherited, ...parsed.cli },
		});
		const sanitized = sanitizeConfig(resolved);

		if (parsed.operation === "check") {
			validateTrackerConfig(resolved.config);
			writeCommandOutput(context, { valid: true, ...sanitized }, parsed.json);
			return;
		}

		writeCommandOutput(context, sanitized, parsed.json);
	},
};

function parseConfigArgs(args: string[]): {
	operation: "show" | "check";
	json: boolean;
	cli: TrackerCliConfig;
} {
	let operation: "show" | "check" | undefined;
	let json = false;
	const cli: TrackerCliConfig = {};

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === undefined) break;

		if (arg === "show" || arg === "check") {
			if (operation !== undefined) {
				throw new CliError(
					`Unexpected argument: ${arg}. Usage: ${configCommand.usage}`,
				);
			}
			operation = arg;
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--queue" || arg === "--board-id" || arg === "--status-map") {
			const value = args[index + 1];
			if (value === undefined) {
				throw new CliError(
					`Missing value for ${arg}. Usage: ${configCommand.usage}`,
				);
			}
			if (arg === "--queue") cli.queue = value;
			else if (arg === "--board-id") cli.boardId = value;
			else cli.statusMap = value;
			index += 1;
			continue;
		}
		if (arg.startsWith("--queue=")) {
			cli.queue = arg.slice("--queue=".length);
			continue;
		}
		if (arg.startsWith("--board-id=")) {
			cli.boardId = arg.slice("--board-id=".length);
			continue;
		}
		if (arg.startsWith("--status-map=")) {
			cli.statusMap = arg.slice("--status-map=".length);
			continue;
		}
		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${configCommand.usage}`,
		);
	}

	if (!operation) {
		throw new CliError(`Missing config command. Usage: ${configCommand.usage}`);
	}

	return { operation, json, cli };
}

export function sanitizeConfig(
	resolved: ResolvedTrackerConfig,
): SanitizedConfig {
	const config = resolved.config;
	return {
		projectPath: resolved.projectPath,
		config: {
			baseUrl: config.baseUrl,
			authType: config.authType,
			...(config.queue === undefined ? {} : { queue: config.queue }),
			...(config.boardId === undefined ? {} : { boardId: config.boardId }),
			statusMap: config.statusMap ?? {},
		},
		sources: resolved.sources,
		credentials: {
			token: config.token ? "configured" : "missing",
			orgId: config.orgId ? "configured" : "missing",
			cloudOrgId: config.cloudOrgId ? "configured" : "missing",
		},
	};
}
