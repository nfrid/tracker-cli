import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import type { CommandContext } from "./types.ts";

function streams(): {
	context: CommandContext;
	stdout: () => string;
	stderr: () => string;
} {
	let output = "";
	let errors = "";
	return {
		context: {
			stdout: {
				write: (value) => {
					output += String(value);
					return true;
				},
			},
			stderr: {
				write: (value) => {
					errors += String(value);
					return true;
				},
			},
		},
		stdout: () => output,
		stderr: () => errors,
	};
}

describe("worklogs CLI", () => {
	test("dry-runs add/edit/delete without loading configuration", async () => {
		let loads = 0;
		for (const args of [
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"P6W",
				"--dry-run",
			],
			["worklogs", "edit", "I", "7", "--duration", "PT300M", "--dry-run"],
			["worklogs", "delete", "I", "7", "--dry-run", "--json"],
		]) {
			const result = streams();
			const exit = await main(
				args,
				async () => {
					loads += 1;
				},
				result.context,
			);
			expect(exit).toBe(0);
			expect(result.stdout()).toContain('"method"');
		}
		expect(loads).toBe(0);
	});

	test("reads exact UTF-8 comment files and checks conflicts before reading", async () => {
		const directory = await mkdtemp("/tmp/tracker-worklogs-");
		try {
			const path = join(directory, "comment.txt");
			await writeFile(path, "line 1\n😀\n", "utf8");
			const result = streams();
			await runCli(
				[
					"--json",
					"worklogs",
					"add",
					"I",
					"--start",
					"2024-01-01T00:00:00Z",
					"--duration",
					"PT1H",
					"--comment-file",
					path,
					"--dry-run",
				],
				result.context,
			);
			expect(JSON.parse(result.stdout()).data.body.comment).toBe(
				"line 1\n😀\n",
			);
			const conflict = streams();
			await expect(
				runCli(
					[
						"--json",
						"worklogs",
						"add",
						"I",
						"--start",
						"2024-01-01T00:00:00Z",
						"--duration",
						"PT1H",
						"--comment=x",
						"--comment-file",
						"/missing",
					],
					conflict.context,
				),
			).rejects.toThrow("cannot be used together");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});
