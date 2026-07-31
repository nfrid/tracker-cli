import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCommand } from "./create.ts";
import type { CommandContext } from "./types.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("create command", () => {
	test("dry-run does not require auth or call fetch", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		const output = createOutput();

		await createCommand.run(
			[
				"--summary",
				"Preview",
				"--field",
				"queue=GEN",
				"--description",
				"exact\ntext",
				"--sprint",
				"S1",
				"--tag",
				"one",
				"--tag",
				"two",
				"--dry-run",
			],
			{
				...output.context,
				config: { env: {} },
			},
		);

		expect(JSON.parse(output.stdout())).toEqual({
			method: "POST",
			path: "/issues",
			body: {
				queue: "GEN",
				summary: "Preview",
				description: "exact\ntext",
				sprint: ["S1"],
				tags: ["one", "two"],
			},
		});
		expect(calls).toBe(0);
		expect(output.stderr()).toBe("");
	});

	test("uses typed CLI queue before generic, environment, and project queues", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-create-"),
		);
		writeFileSync(join(root, ".tracker.json"), '{"queue":"PROJECT"}');
		try {
			for (const [args, expected] of [
				[["--summary", "S", "--dry-run"], "ENV"],
				[["--summary", "S", "--field", "queue=GEN", "--dry-run"], "GEN"],
				[
					[
						"--summary",
						"S",
						"--queue",
						"CLI",
						"--field",
						"queue=GEN",
						"--dry-run",
					],
					"CLI",
				],
			] as const) {
				const output = createOutput();
				await createCommand.run([...args], {
					...output.context,
					config: {
						cwd: root,
						env: { YANDEX_TRACKER_QUEUE: "ENV" },
					},
				});
				expect(JSON.parse(output.stdout()).body.queue).toBe(expected);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("description and description-file conflict and file content is exact", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-create-"),
		);
		const path = join(root, "description.txt");
		writeFileSync(path, "  from file\n", "utf8");
		try {
			const conflict = createOutput();
			await expect(
				createCommand.run(
					[
						"--summary",
						"S",
						"--queue",
						"Q",
						"--description",
						"inline",
						"--description-file",
						path,
					],
					conflict.context,
				),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

			const output = createOutput();
			await createCommand.run(
				[
					"--summary",
					"S",
					"--queue",
					"Q",
					"--description-file",
					path,
					"--dry-run",
				],
				output.context,
			);
			expect(JSON.parse(output.stdout()).body.description).toBe(
				"  from file\n",
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

function createOutput() {
	let stdout = "";
	let stderr = "";
	const context: CommandContext = {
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
	};
	return { context, stdout: () => stdout, stderr: () => stderr };
}
