import { describe, expect, test } from "bun:test";
import { Command } from "commander";
import { registerResourceCommand } from "./register.ts";

describe("resource CLI registration seam", () => {
	test("registers nested resource commands with common options", () => {
		const program = new Command();
		const resource = registerResourceCommand(program, {
			name: "comments",
			description: "comment resources",
			register: (command) => {
				registerResourceCommand(command, {
					name: "list",
					description: "list comments",
					register: () => {},
				});
			},
		});

		expect(resource.name()).toBe("comments");
		expect(resource.commands[0]?.name()).toBe("list");
		for (const option of [
			"--format <format>",
			"--color",
			"--no-color",
			"--queue <queue>",
			"--board-id <boardId>",
			"--status-map <json>",
			"--json",
		]) {
			expect(resource.options.some((item) => item.flags === option)).toBe(true);
			expect(
				resource.commands[0]?.options.some((item) => item.flags === option),
			).toBe(true);
		}
	});
});
