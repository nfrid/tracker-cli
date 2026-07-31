import { type Command, Option } from "commander";

/**
 * Registration seam for future resource modules. Registration only builds the
 * Commander tree; runCli remains responsible for output validation and CLI
 * preflight before any handler can run.
 */
export type ResourceCommandRegistration = {
	name: string;
	description: string;
	register: (command: Command) => void;
};

export type ResourceCommandOptions = {
	includeOutput?: boolean;
	includeConfig?: boolean;
};

/** Register a resource or nested resource command with shared options. */
export function registerResourceCommand(
	parent: Command,
	registration: ResourceCommandRegistration,
	options: ResourceCommandOptions = {},
): Command {
	const command = parent
		.command(registration.name)
		.description(registration.description);

	if (options.includeOutput !== false) addResourceOutputOptions(command);
	if (options.includeConfig !== false) addResourceConfigOptions(command);
	registration.register(command);
	return command;
}

export function addResourceOutputOptions(command: Command): void {
	command.addOption(new Option("--format <format>", "output format"));
	command.addOption(new Option("--color", "force colored output"));
	command.addOption(new Option("--no-color", "disable colored output"));
}

export function addResourceConfigOptions(command: Command): void {
	command.addOption(new Option("--queue <queue>", "default Tracker queue"));
	command.addOption(
		new Option("--board-id <boardId>", "default Tracker board ID"),
	);
	command.addOption(
		new Option("--status-map <json>", "JSON object of status aliases"),
	);
	command.addOption(new Option("--json", "write a versioned JSON envelope"));
}
