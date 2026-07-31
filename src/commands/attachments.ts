import { downloadIssueAttachments } from "../attachments/download.ts";
import { isDefaultRawOutput, writeCommandOutput } from "../cli/output.ts";
import { resolveTrackerConfig, validateTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import type { Command } from "./types.ts";

export const attachmentsCommand: Command = {
	name: "attachments",
	description:
		"Download issue description/comment attachments to a temp directory.",
	usage: "tracker-cli attachments <issue-key> [--dir <path>] [--json]",
	async run(args, context) {
		const { issueKey, dir, json } = parseAttachmentsArgs(args);
		const config = validateTrackerConfig(
			resolveTrackerConfig(context.config).config,
		);
		const result = await downloadIssueAttachments(issueKey, { dir, config });

		if (!result && isDefaultRawOutput(context, json)) {
			context.stdout.write("No attachment links found.\n");
			return;
		}

		writeCommandOutput(context, result, json);
	},
};

function parseAttachmentsArgs(args: string[]): {
	issueKey: string;
	dir?: string;
	json: boolean;
} {
	let issueKey: string | undefined;
	let dir: string | undefined;
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];

		if (arg === undefined) {
			break;
		}

		if (arg === "--dir") {
			const value = args[index + 1];

			if (!value) {
				throw new CliError(
					`Missing value for --dir. Usage: ${attachmentsCommand.usage}`,
				);
			}

			dir = value;
			index += 1;
			continue;
		}

		if (arg.startsWith("--dir=")) {
			dir = arg.slice("--dir=".length);
			continue;
		}

		if (arg === "--json") {
			json = true;
			continue;
		}

		if (issueKey === undefined) {
			issueKey = arg;
			continue;
		}

		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${attachmentsCommand.usage}`,
		);
	}

	if (!issueKey) {
		throw new CliError(`Missing issue key. Usage: ${attachmentsCommand.usage}`);
	}

	return { issueKey, dir, json };
}
