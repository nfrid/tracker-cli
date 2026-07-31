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
	test("bare group help skips configuration loading", async () => {
		let loads = 0;
		const result = streams();
		expect(
			await main(
				["--json", "worklogs"],
				async () => {
					loads += 1;
				},
				result.context,
			),
		).toBe(0);
		expect(loads).toBe(0);
		expect(result.stdout()).toContain("Commands:");
	});

	test("preflights add/edit arguments before env loading", async () => {
		for (const args of [
			["--json", "worklogs", "add", "--duration", "PT1H"],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"--dry-run",
				"--duration",
				"PT1H",
			],
			["--json", "worklogs", "edit", "I", "--duration", "PT1H"],
			["--json", "worklogs", "edit", "I", "7", "--duration", "--dry-run"],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"PT1H",
				"--comment",
				"--dry-run",
			],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"PT1H",
				"--comment",
			],
			[
				"--json",
				"worklogs",
				"edit",
				"I",
				"7",
				"--duration",
				"PT1H",
				"--comment-file",
			],
			["--json", "worklogs", "delete", "I", "7", "extra", "--confirm"],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2023-02-29T00:00:00Z",
				"--duration",
				"PT1H",
			],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"PT0S",
			],
			[
				"--json",
				"worklogs",
				"add",
				"bad\nissue",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"PT1H",
			],
			[
				"--json",
				"worklogs",
				"add",
				"I",
				"--start",
				"2024-01-01T00:00:00Z",
				"--duration",
				"PT1H",
				"--comment=\u0000",
			],
			["--json", "worklogs", "edit", "I", "bad\nrecord", "--duration", "PT1H"],
			["--json", "worklogs", "edit", "I", "7", "--duration", "PT0S"],
			[
				"--json",
				"worklogs",
				"edit",
				"I",
				"7",
				"--duration",
				"PT1H",
				"--comment=\u0000",
			],
			["--json", "worklogs", "delete", "bad\nissue", "7", "--confirm"],
			["--json", "worklogs", "delete", "I", "bad\nrecord", "--confirm"],
		]) {
			let loads = 0;
			const result = streams();
			expect(
				await main(
					args,
					async () => {
						loads += 1;
						throw new Error("loader must not run");
					},
					result.context,
				),
			).not.toBe(0);
			expect(loads).toBe(0);
			expect(JSON.parse(result.stdout()).error.code).toBe("INVALID_ARGUMENT");
		}
		let loads = 0;
		expect(
			await main(
				[
					"worklogs",
					"add",
					"I",
					"--start",
					"2024-01-01T00:00:00Z",
					"--duration",
					"PT1H",
				],
				async () => {
					loads += 1;
				},
				streams().context,
				async () => {},
			),
		).toBe(0);
		expect(loads).toBe(1);
	});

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
				"--comment=",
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

	test("runs the live operation matrix with exact v3 requests and output positions", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ url: string; method: string; body?: string }> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				url: String(input),
				method: request.method,
				body: init?.body === undefined ? undefined : String(init.body),
			});
			if (request.method === "DELETE")
				return new Response(null, { status: 204 });
			if (request.method === "GET" || request.url.endsWith("/_search"))
				return Response.json([
					{ id: "7", start: "2024-01-01T00:00:00Z", duration: "PT1H" },
				]);
			return Response.json(
				{ id: "7", start: "2024-01-01T00:00:00Z", duration: "PT1H" },
				{ status: request.method === "POST" ? 201 : 200 },
			);
		}) as typeof fetch;
		try {
			const config = {
				env: {
					YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
					YANDEX_TRACKER_TOKEN: "token",
					YANDEX_TRACKER_ORG_ID: "org",
				},
			};
			const cases = [
				["--json", "worklogs", "list", "I"],
				["worklogs", "--json", "search", "--created-by", "alice"],
				[
					"worklogs",
					"add",
					"I",
					"--start",
					"2024-01-01T00:00:00Z",
					"--duration",
					"PT1H",
					"--comment",
					"",
					"--json",
				],
				["--json", "worklogs", "edit", "I", "7", "--duration", "PT2H"],
				["worklogs", "delete", "I", "7", "--confirm", "--json"],
			] as string[][];
			const documents: unknown[] = [];
			for (const args of cases) {
				const result = streams();
				await runCli(args, { ...result.context, config });
				documents.push(JSON.parse(result.stdout()));
				expect(result.stderr()).toBe("");
			}
			expect(documents).toHaveLength(5);
			expect(
				documents.every((item) => (item as { ok?: boolean }).ok === true),
			).toBe(true);
			expect((documents[4] as { data: unknown }).data).toBeNull();
			expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
				"GET https://tracker.test/v3/issues/I/worklog",
				"POST https://tracker.test/v3/worklog/_search",
				"POST https://tracker.test/v3/issues/I/worklog",
				"PATCH https://tracker.test/v3/issues/I/worklog/7",
				"DELETE https://tracker.test/v3/issues/I/worklog/7",
			]);
			expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
				createdBy: "alice",
			});
			expect(JSON.parse(calls[2]?.body ?? "{}")).toEqual({
				start: "2024-01-01T00:00:00Z",
				duration: "PT1H",
				comment: "",
			});
			expect(JSON.parse(calls[3]?.body ?? "{}")).toEqual({ duration: "PT2H" });
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("maps mutation API failures to one redacted JSON envelope", async () => {
		const originalFetch = globalThis.fetch;
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches += 1;
			return new Response("token=token secret-body", { status: 500 });
		}) as unknown as typeof fetch;
		try {
			const result = streams();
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
					],
					{
						...result.context,
						config: {
							env: {
								YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
								YANDEX_TRACKER_TOKEN: "token",
								YANDEX_TRACKER_ORG_ID: "org",
							},
						},
					},
				),
			).rejects.toBeTruthy();
			const document = JSON.parse(result.stdout());
			expect(document).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "API_ERROR" },
			});
			expect(fetches).toBe(1);
			expect(result.stdout()).not.toContain("token=token");
			expect(result.stdout()).not.toContain("secret-body");
			expect(result.stderr()).toBe("");
		} finally {
			globalThis.fetch = originalFetch;
		}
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
