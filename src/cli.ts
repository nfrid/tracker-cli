import { Command as CommanderCommand, CommanderError, Option } from "commander";
import { writeCliJsonError } from "./cli/errors.ts";
import { redactSecrets } from "./cli/output.ts";
import { attachmentsCommand } from "./commands/attachments.ts";
import { issueCommand } from "./commands/issue.ts";
import type { CommandContext } from "./commands/types.ts";
import { CliError } from "./errors.ts";
import { styles } from "./styles.ts";
import { TrackerApiError } from "./tracker/client.ts";

const VERSION = "0.1.0";

function createProgram(context: CommandContext): CommanderCommand {
	const program = new CommanderCommand();

	program
		.name("tracker-cli")
		.description(
			"A Bun-powered CLI for extracting and refining Yandex Tracker ticket data.",
		)
		.version(VERSION, "-v, --version", "output the version number")
		.showSuggestionAfterError()
		.exitOverride()
		.configureOutput({
			writeOut: (text) => context.stdout.write(text),
			writeErr: (text) => context.stderr.write(text),
			outputError: () => {},
		});

	program.addOption(
		new Option("--color", "force colored output").conflicts("noColor"),
	);
	program.addOption(new Option("--no-color", "disable colored output"));
	program.addOption(new Option("--json", "write versioned JSON envelopes"));

	program.addHelpText(
		"after",
		`
Environment:
  YANDEX_TRACKER_ORG_ID       Yandex Tracker organization ID
  YANDEX_TRACKER_TOKEN        OAuth or IAM token for Yandex Tracker API
  YANDEX_TRACKER_TOKEN_TYPE   Token type: oauth (default) or iam
  YANDEX_TRACKER_CLOUD_ORG_ID Optional cloud organization ID; uses X-Cloud-Org-ID
`,
	);

	program
		.command(`${issueCommand.name} <issue-key>`)
		.description(issueCommand.description)
		.option(
			"-f, --fields <fields>",
			"comma-separated fields to include, or 'all' for all fields",
			"summary,description,comments,mergeRequests",
		)
		.option("--raw", "skip output formatting")
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (
				issueKey: string,
				options: { fields: string; raw?: boolean; json?: boolean },
			) => {
				const json = options.json || program.opts().json === true;
				await issueCommand.run(
					[
						issueKey,
						"--fields",
						options.fields,
						...(options.raw ? ["--raw"] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	program
		.command(`${attachmentsCommand.name} <issue-key>`)
		.description(attachmentsCommand.description)
		.option(
			"--dir <path>",
			"directory to write files into; defaults to a temp dir",
		)
		.option("--json", "write a versioned JSON envelope")
		.action(
			async (issueKey: string, options: { dir?: string; json?: boolean }) => {
				const json = options.json || program.opts().json === true;
				await attachmentsCommand.run(
					[
						issueKey,
						...(options.dir ? ["--dir", options.dir] : []),
						...(json ? ["--json"] : []),
					],
					context,
				);
			},
		);

	return program;
}

export async function runCli(
	args: string[],
	context: CommandContext = {
		stdout: process.stdout,
		stderr: process.stderr,
	},
): Promise<void> {
	try {
		if (
			isJsonMode(args) &&
			!args.some(
				(arg) =>
					arg === "issue" ||
					arg === "attachments" ||
					arg === "--help" ||
					arg === "-h" ||
					arg === "--version" ||
					arg === "-v",
			)
		) {
			throw new CliError(
				"A command is required (issue or attachments)",
				1,
				"INVALID_ARGUMENT",
			);
		}
		await createProgram(context).parseAsync(args, { from: "user" });
	} catch (error) {
		if (
			error instanceof CommanderError &&
			(error.code === "commander.helpDisplayed" ||
				error.code === "commander.version")
		) {
			return;
		}

		if (isJsonMode(args)) {
			writeCliJsonError(context, error);
		}

		throw error;
	}
}

export function isJsonMode(args: string[]): boolean {
	return args.some((arg) => arg === "--json");
}

export function formatCliError(error: unknown): string {
	if (error instanceof CommanderError) {
		return styles.error(String(redactSecrets(error.message)));
	}

	if (error instanceof TrackerApiError) {
		const details = error.responseBody ? `\n${error.responseBody}` : "";

		return styles.error(String(redactSecrets(`${error.message}${details}`)));
	}

	if (error instanceof Error) {
		return styles.error(String(redactSecrets(error.message)));
	}

	return styles.error(String(redactSecrets(String(error))));
}

export function getCliExitCode(error: unknown): number {
	if (error instanceof CommanderError) {
		return error.exitCode;
	}

	return error instanceof CliError ? error.exitCode : 1;
}
