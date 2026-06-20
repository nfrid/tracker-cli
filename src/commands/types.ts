export type CommandContext = {
	stdout: Pick<typeof process.stdout, "write">;
	stderr: Pick<typeof process.stderr, "write">;
};

export type Command = {
	name: string;
	description: string;
	usage: string;
	run(args: string[], context: CommandContext): Promise<void> | void;
};
