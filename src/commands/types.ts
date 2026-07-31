import type { ResolveTrackerConfigOptions } from "../config.ts";

export type CommandContext = {
	stdout: Pick<typeof process.stdout, "write">;
	stderr: Pick<typeof process.stderr, "write">;
	/** Optional dependency injection for configuration commands and tests. */
	config?: Pick<ResolveTrackerConfigOptions, "cwd" | "env" | "cli">;
};

export type Command = {
	name: string;
	description: string;
	usage: string;
	run(args: string[], context: CommandContext): Promise<void> | void;
};
