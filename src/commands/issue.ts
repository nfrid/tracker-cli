import { getTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { Command } from "./types.ts";

export const issueCommand: Command = {
	name: "issue",
	description: "Fetch a Yandex Tracker issue with comments.",
	usage: "tracker-cli issue <issue-key>",
	async run(args, context) {
		const issueKey = args[0];

		if (!issueKey) {
			throw new CliError(
				"Missing issue key. Usage: tracker-cli issue <issue-key>",
			);
		}

		if (args.length > 1) {
			throw new CliError(
				`Unexpected arguments: ${args.slice(1).join(" ")}. Usage: tracker-cli issue <issue-key>`,
			);
		}

		const tracker = new TrackerClient(getTrackerConfig());
		const issue = await tracker.getIssueWithComments(issueKey);

		context.stdout.write(`${JSON.stringify(issue, null, 2)}\n`);
	},
};
