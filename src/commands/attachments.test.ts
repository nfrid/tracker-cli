import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import type { CommandContext } from "./types.ts";

function output(): {
	context: CommandContext;
	stdout: () => string;
	stderr: () => string;
} {
	let out = "";
	let err = "";
	return {
		context: {
			stdout: {
				write: (value) => {
					out += String(value);
					return true;
				},
			},
			stderr: {
				write: (value) => {
					err += String(value);
					return true;
				},
			},
		},
		stdout: () => out,
		stderr: () => err,
	};
}

describe("attachments command safety", () => {
	test("bare group is help and duplicate options preflight", async () => {
		const help = output();
		await runCli(["attachments"], help.context);
		expect(help.stdout()).toContain("Commands:");
		const duplicate = output();
		await expect(
			runCli(
				["attachments", "list", "I", "--limit", "1", "--limit", "2"],
				duplicate.context,
			),
		).rejects.toThrow("--limit may be supplied only once");
	});

	test("help and version bypass attachment validation and env loading", async () => {
		for (const args of [
			["attachments", "--filename=../bad", "--help"],
			["attachments", "--dir", "--dir", "x", "--help"],
			["attachments", "upload", "I", "--file=/missing", "--help"],
			[
				"attachments",
				"upload-temp",
				"--file=/missing",
				"--filename=../bad",
				"--version",
			],
		]) {
			const result = output();
			let loads = 0;
			const exit = await main(
				args,
				async () => {
					loads += 1;
					throw new Error("must not load");
				},
				result.context,
			);
			expect(exit).toBe(0);
			expect(loads).toBe(0);
		}
	});

	test("upload dry-run stats only, skips env, and omits optional query", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-attachments-command-"),
		);
		try {
			const path = join(directory, "emoji-😀.txt");
			await writeFile(path, "bytes");
			const result = output();
			let loads = 0;
			const exit = await main(
				["--json", "attachments", "upload-temp", "--file", path, "--dry-run"],
				async () => {
					loads += 1;
				},
				result.context,
				async (args, streams) => runCli(args, streams),
			);
			expect(exit).toBe(0);
			expect(loads).toBe(0);
			const data = JSON.parse(result.stdout()).data;
			expect(data.query).toBeUndefined();
			expect(data.multipart.name).toBe("emoji-😀.txt");
			expect(data.multipart.type).toBe("text/plain;charset=utf-8");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("runs the live official matrix with injected context and exact requests", async () => {
		const directory = await mkdtemp(join(tmpdir(), "tracker-live-"));
		const source = join(directory, "source.txt");
		await writeFile(source, "upload-bytes");
		const original = globalThis.fetch;
		const calls: Array<{
			url: string;
			method?: string;
			formName?: string;
			formBytes?: string;
		}> = [];
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			const request = new Request(url, init);
			const item: {
				url: string;
				method?: string;
				formName?: string;
				formBytes?: string;
			} = { url, method: request.method };
			if (request.method === "POST") {
				const form = await request.formData();
				const file = form.get("file") as Blob & { name?: string };
				item.formName = file.name;
				item.formBytes = await file.text();
			}
			calls.push(item);
			if (url.endsWith("/issues/I/attachments"))
				return Response.json([{ id: 7, name: "report.txt" }]);
			if (url.includes("/issues/I/attachments/?filename=explicit.txt"))
				return Response.json({ id: 8, name: "explicit.txt" }, { status: 201 });
			if (url.endsWith("/attachments/"))
				return Response.json({ id: 9, name: "source.txt" }, { status: 201 });
			if (request.method === "GET")
				return new Response("download-bytes", {
					headers: { "content-type": "text/plain" },
				});
			if (request.method === "DELETE")
				return new Response(null, { status: 204 });
			return new Response("unexpected", { status: 500 });
		}) as typeof fetch;
		const context: CommandContext = {
			...output().context,
			config: {
				env: {
					YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
					YANDEX_TRACKER_TOKEN: "context-token",
					YANDEX_TRACKER_ORG_ID: "context-org",
				},
			},
		};
		try {
			const responses: string[] = [];
			for (const args of [
				["--json", "attachments", "list", "I"],
				[
					"attachments",
					"--json",
					"upload",
					"I",
					"--file",
					source,
					"--filename",
					"explicit.txt",
				],
				[
					"attachments",
					"upload-temp",
					"--format",
					"json",
					"--color",
					"--file",
					source,
				],
				[
					"attachments",
					"download",
					"I",
					"7",
					"--filename",
					"report.txt",
					"--json",
					"--dir",
					directory,
				],
				["--json", "attachments", "delete", "I", "7", "--confirm"],
			]) {
				const streams = output();
				await runCli(args, {
					...context,
					stdout: streams.context.stdout,
					stderr: streams.context.stderr,
				});
				responses.push(streams.stdout());
			}
			expect(responses.map((value) => JSON.parse(value).ok ?? true)).toEqual([
				true,
				true,
				true,
				true,
				true,
			]);
			expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
				"GET https://tracker.test/v3/issues/I/attachments",
				"POST https://tracker.test/v3/issues/I/attachments/?filename=explicit.txt",
				"POST https://tracker.test/v3/attachments/",
				"GET https://tracker.test/v3/issues/I/attachments/7/report.txt",
				"DELETE https://tracker.test/v3/issues/I/attachments/7",
			]);
			expect(calls[1]?.formName).toBe("explicit.txt");
			expect(calls[1]?.formBytes).toBe("upload-bytes");
			expect(calls[2]?.formName).toBe("source.txt");
			expect(calls[2]?.formBytes).toBe("upload-bytes");
			const downloadedPath = JSON.parse(responses[3] ?? "{}").data.path;
			expect(downloadedPath.endsWith("/report.txt")).toBe(true);
			expect(await Bun.file(downloadedPath).text()).toBe("download-bytes");
		} finally {
			globalThis.fetch = original;
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("covers dry-run upload/delete positions without fetch or file content", async () => {
		const directory = await mkdtemp(join(tmpdir(), "tracker-dry-matrix-"));
		const source = join(directory, "dry.txt");
		await writeFile(source, "secret-bytes");
		const original = globalThis.fetch;
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches += 1;
			throw new Error("dry-run must not fetch");
		}) as unknown as typeof fetch;
		try {
			const cases = [
				["--json", "attachments", "upload", "I", "--file", source, "--dry-run"],
				[
					"attachments",
					"--json",
					"upload",
					"I",
					"--file",
					source,
					"--filename",
					"explicit.txt",
					"--dry-run",
				],
				[
					"attachments",
					"upload-temp",
					"--format",
					"json",
					"--color",
					"--file",
					source,
					"--dry-run",
				],
				[
					"--format",
					"json",
					"attachments",
					"upload-temp",
					"--file",
					source,
					"--filename",
					"explicit.txt",
					"--dry-run",
				],
				["attachments", "delete", "I", "7", "--dry-run", "--json"],
				["--json", "attachments", "delete", "I", "8", "--dry-run"],
			];
			for (const args of cases) {
				const streams = output();
				const exit = await main(
					args,
					async () => {
						throw new Error("dry-run must not load env");
					},
					streams.context,
					async (runArgs, runStreams) => runCli(runArgs, runStreams),
				);
				expect(exit).toBe(0);
				const text = streams.stdout();
				expect(text).not.toContain("secret-bytes");
				expect(text).not.toContain(directory);
			}
			expect(fetches).toBe(0);
		} finally {
			globalThis.fetch = original;
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("maps live upload and delete API failures to one safe JSON envelope", async () => {
		const directory = await mkdtemp(join(tmpdir(), "tracker-api-errors-"));
		const source = join(directory, "error.txt");
		await writeFile(source, "file-secret");
		const original = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = (async (_input, init) => {
			calls += 1;
			return new Response("token=context-token file-secret", {
				status: init?.method === "DELETE" ? 404 : 422,
			});
		}) as typeof fetch;
		const config = {
			env: {
				YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
				YANDEX_TRACKER_TOKEN: "context-token",
				YANDEX_TRACKER_ORG_ID: "context-org",
			},
		};
		try {
			for (const args of [
				["--json", "attachments", "upload", "I", "--file", source],
				["attachments", "delete", "I", "7", "--confirm", "--json"],
			]) {
				const streams = output();
				const exit = await main(
					args,
					async () => undefined,
					{ ...streams.context, config },
					async (runArgs, runStreams) => runCli(runArgs, runStreams),
				);
				expect(exit).not.toBe(0);
				expect(JSON.parse(streams.stdout())).toMatchObject({
					schemaVersion: 1,
					ok: false,
					error: { code: expect.any(String) },
				});
				expect(streams.stderr()).toBe("");
				expect(streams.stdout()).not.toContain("token=context-token");
				expect(streams.stdout()).not.toContain("file-secret");
			}
			expect(calls).toBe(2);
		} finally {
			globalThis.fetch = original;
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("invalid explicit filename is rejected before env and stat", async () => {
		const result = output();
		let loads = 0;
		const exit = await main(
			[
				"attachments",
				"upload-temp",
				"--file=/missing",
				"--filename=../bad",
				"--dry-run",
			],
			async () => {
				loads += 1;
			},
			result.context,
			async () => undefined,
		);
		expect(exit).not.toBe(0);
		expect(loads).toBe(0);
		expect(result.stderr()).toContain("unsafe");
	});
});
