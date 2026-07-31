import type { ColorMode, OutputFormat } from "../cli/format.ts";
import type { ResolveTrackerConfigOptions } from "../config.ts";

export type CommandStream = Pick<typeof process.stdout, "write"> & {
	isTTY?: boolean;
};

export type OutputPreferences = {
	format: OutputFormat;
	/** Preferred spelling; `formatExplicit` and `explicit` are accepted aliases. */
	explicitFormat?: boolean;
	formatExplicit?: boolean;
	explicit?: boolean;
	color?: ColorMode;
	colorMode?: ColorMode;
	isTTY?: boolean;
};

export type CommandContext = {
	stdout: CommandStream;
	stderr: CommandStream;
	/** Resolved once by runCli; direct command callers may omit it. */
	output?: OutputPreferences;
	/** Backwards/embedding alias for callers that name this preferences. */
	outputPreferences?: OutputPreferences;
	/** Optional dependency injection for configuration commands and tests. */
	config?: Pick<ResolveTrackerConfigOptions, "cwd" | "env" | "cli">;
};

export type Command = {
	name: string;
	description: string;
	usage: string;
	run(args: string[], context: CommandContext): Promise<void> | void;
};
