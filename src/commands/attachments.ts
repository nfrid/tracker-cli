import { downloadIssueAttachments } from "../attachments/download.ts";
import { CliError } from "../errors.ts";
import type { Command } from "./types.ts";

export const attachmentsCommand: Command = {
	name: "attachments",
	description:
		"Download issue description/comment attachments to a temp directory.",
	usage: "tracker-cli attachments <issue-key> [--dir <path>]",
	async run(args, context) {
		const { issueKey, dir } = parseAttachmentsArgs(args);
		const result = await downloadIssueAttachments(issueKey, { dir });

		if (!result) {
			context.stdout.write("No attachment links found.\n");
			return;
		}

		context.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	},
};

function parseAttachmentsArgs(args: string[]): {
	issueKey: string;
	dir?: string;
} {
	const issueKey = args[0];

	if (!issueKey) {
		throw new CliError(`Missing issue key. Usage: ${attachmentsCommand.usage}`);
	}

	let dir: string | undefined;
	const remainingArgs = args.slice(1);

	for (let index = 0; index < remainingArgs.length; index += 1) {
		const arg = remainingArgs[index];

		if (arg === "--dir") {
			const value = remainingArgs[index + 1];

			if (!value) {
				throw new CliError(
					`Missing value for --dir. Usage: ${attachmentsCommand.usage}`,
				);
			}

			dir = value;
			index += 1;
			continue;
		}

		if (arg?.startsWith("--dir=")) {
			dir = arg.slice("--dir=".length);
			continue;
		}

		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${attachmentsCommand.usage}`,
		);
	}

	return { issueKey, dir };
}
