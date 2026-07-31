import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandContext } from "./types.ts";
import { updateCommand } from "./update.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("update command", () => {
	test("dry-run does not resolve auth or project configuration", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-update-"),
		);
		writeFileSync(join(root, ".tracker.json"), "not-json", "utf8");
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		const output = createOutput();
		try {
			await updateCommand.run(
				[
					" BTB/1 ",
					"--field",
					"description=generic",
					"--description",
					"exact\ntext",
					"--unset",
					"assignee",
					"--clear-tags",
					"--dry-run",
				],
				{ ...output.context, config: { cwd: root, env: {} } },
			);
			expect(JSON.parse(output.stdout())).toEqual({
				method: "PATCH",
				path: "/issues/BTB%2F1",
				body: {
					description: "exact\ntext",
					assignee: null,
					tags: [],
				},
			});
			expect(calls).toBe(0);
			expect(output.stderr()).toBe("");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("description files preserve exact empty and UTF-8 content", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-update-"),
		);
		const path = join(root, "description.txt");
		const emptyPath = join(root, "empty.txt");
		writeFileSync(path, "  exact\n", "utf8");
		writeFileSync(emptyPath, "", "utf8");
		try {
			for (const [file, expected] of [
				[path, "  exact\n"],
				[emptyPath, ""],
			] as const) {
				const output = createOutput();
				await updateCommand.run(
					["BTB-1", "--description-file", file, "--dry-run"],
					output.context,
				);
				expect(JSON.parse(output.stdout()).body.description).toBe(expected);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("rejects description conflicts and clear collisions", async () => {
		for (const args of [
			["BTB-1", "--description", "x", "--description-file", "/missing"],
			["BTB-1", "--unset", "assignee", "--assignee", "ada", "--dry-run"],
			["BTB-1", "--clear-tags", "--tag", "tag", "--dry-run"],
		]) {
			await expect(
				updateCommand.run(args, createOutput().context),
			).rejects.toMatchObject({
				code: "INVALID_ARGUMENT",
			});
		}
	});
});

function createOutput(): {
	context: CommandContext;
	stdout(): string;
	stderr(): string;
} {
	let stdout = "";
	let stderr = "";
	return {
		context: {
			stdout: {
				write: (value) => {
					stdout += value;
					return true;
				},
			},
			stderr: {
				write: (value) => {
					stderr += value;
					return true;
				},
			},
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}
