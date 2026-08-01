import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	deleteAttachment,
	downloadAttachment,
	listAttachments,
	uploadAttachment,
	uploadTemporaryAttachment,
} from "./index.ts";

const config = {
	baseUrl: "https://tracker.test/v2",
	token: "token-value",
	authType: "oauth" as const,
	orgId: "org-value",
};

describe("official attachment service", () => {
	test("uses exact v3 list, multipart, binary, and delete requests", async () => {
		const original = globalThis.fetch;
		const calls: Array<{ url: string; init: RequestInit }> = [];
		let listCalls = 0;
		globalThis.fetch = (async (input, init) => {
			const request = init ?? {};
			calls.push({ url: String(input), init: request });
			if (request.method === "GET" && String(input).endsWith("/attachments")) {
				listCalls += 1;
				if (listCalls === 1) {
					return new Response("busy", {
						status: 429,
						headers: { "retry-after": "0" },
					});
				}
				return Response.json([{ id: 7, name: "report.txt", extra: true }]);
			}
			if (request.method === "GET") {
				return new Response("bytes", {
					status: 200,
					headers: { "content-type": "text/plain" },
				});
			}
			if (request.method === "DELETE")
				return new Response(null, { status: 204 });
			const body = request.body;
			expect(body).toBeInstanceOf(FormData);
			const constructed = new Request(String(input), request);
			const contentType = constructed.headers.get("content-type") ?? "";
			expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
			const form = await constructed.formData();
			const file = form.get("file");
			expect(file).toBeInstanceOf(Blob);
			expect(["report.txt", "attachment"]).toContain(
				(file as Blob & { name?: string }).name ?? "",
			);
			return Response.json({ id: 8, name: "report.txt" }, { status: 201 });
		}) as typeof fetch;
		const dir = await mkdtemp(join(tmpdir(), "tracker-attachments-test-"));
		try {
			expect(await listAttachments("ISSUE/7", { config, limit: 1 })).toEqual([
				{ id: 7, name: "report.txt", extra: true },
			]);
			expect(
				await uploadAttachment("ISSUE/7", new Blob(["x"]), {
					config,
					filename: "report.txt",
				}),
			).toMatchObject({ id: 8 });
			expect(
				await uploadTemporaryAttachment(new Blob(["x"]), { config }),
			).toMatchObject({ id: 8 });
			const downloaded = await downloadAttachment("ISSUE/7", "7", {
				config,
				filename: "report.txt",
				dir,
			});
			expect(await readFile(downloaded.path, "utf8")).toBe("bytes");
			expect(await deleteAttachment("ISSUE/7", "7", { config })).toBeNull();
			expect(calls.map((call) => call.url)).toEqual([
				"https://tracker.test/v3/issues/ISSUE%2F7/attachments",
				"https://tracker.test/v3/issues/ISSUE%2F7/attachments",
				"https://tracker.test/v3/issues/ISSUE%2F7/attachments/?filename=report.txt",
				"https://tracker.test/v3/attachments/",
				"https://tracker.test/v3/issues/ISSUE%2F7/attachments/7/report.txt",
				"https://tracker.test/v3/issues/ISSUE%2F7/attachments/7",
			]);
			expect(calls.at(-1)?.init.method).toBe("DELETE");
		} finally {
			globalThis.fetch = original;
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("bounds explicit metadata read retries to two retries", async () => {
		const original = globalThis.fetch;
		let attempts = 0;
		try {
			globalThis.fetch = (async () => {
				attempts += 1;
				if (attempts < 3)
					return new Response("busy", {
						status: 503,
						headers: { "retry-after": "0" },
					});
				return Response.json([{ id: 7, name: "report.txt" }]);
			}) as unknown as typeof fetch;
			await expect(
				listAttachments("I", { config, maxRetries: 99 }),
			).resolves.toHaveLength(1);
			expect(attempts).toBe(3);
		} finally {
			globalThis.fetch = original;
		}
	});

	test("normalizes schema, HTTP, redaction, and abort failures", async () => {
		const original = globalThis.fetch;
		try {
			globalThis.fetch = (async (
				_input: string | URL | Request,
				_init?: RequestInit,
			) => Response.json({ bad: true })) as unknown as typeof fetch;
			await expect(listAttachments("I", { config })).rejects.toThrow(
				"invalid response",
			);
			for (const status of [401, 422]) {
				globalThis.fetch = (async () =>
					new Response("token-value", { status })) as unknown as typeof fetch;
				const failure = await listAttachments("I", { config }).then(
					() => ({ responseBody: "" }),
					(error: unknown) => error as { responseBody?: string },
				);
				expect(failure.responseBody).not.toContain("token-value");
			}
			const controller = new AbortController();
			globalThis.fetch = (() =>
				new Promise<Response>(() => undefined)) as unknown as typeof fetch;
			const pending = listAttachments("I", {
				config,
				signal: controller.signal,
			});
			controller.abort();
			await expect(pending).rejects.toThrow();
		} finally {
			globalThis.fetch = original;
		}
	});

	test("never retries upload or delete mutations", async () => {
		const original = globalThis.fetch;
		try {
			for (const status of [429, 500]) {
				let calls = 0;
				globalThis.fetch = (async () => {
					calls += 1;
					return new Response("failure", { status });
				}) as unknown as typeof fetch;
				await expect(
					uploadTemporaryAttachment(new Blob(["x"]), { config }),
				).rejects.toThrow();
				expect(calls).toBe(1);
				calls = 0;
				await expect(deleteAttachment("I", "7", { config })).rejects.toThrow();
				expect(calls).toBe(1);
			}
		} finally {
			globalThis.fetch = original;
		}
	});

	test("does not invoke caller-defined Blob or File metadata getters", async () => {
		let getterCalls = 0;
		class EvilBlob extends Blob {
			override get type(): string {
				getterCalls += 1;
				return "evil";
			}
			get name(): string {
				getterCalls += 1;
				return "../evil";
			}
		}
		class EvilFile extends File {
			override get type(): string {
				getterCalls += 1;
				return "evil";
			}
			override get name(): string {
				getterCalls += 1;
				return "../evil";
			}
		}
		const seen: string[] = [];
		const client = {
			request: async (_path: string, options: RequestInit) => {
				const file = (options.body as FormData).get("file") as Blob & {
					name?: string;
				};
				seen.push(`${file.name}:${file.type}`);
				return 1;
			},
		};
		await uploadTemporaryAttachment(new EvilBlob(["x"]), {
			client: client as never,
		});
		await uploadTemporaryAttachment(new EvilFile(["x"], "safe.txt"), {
			client: client as never,
		});
		expect(getterCalls).toBe(0);
		expect(seen[0]).toBe("attachment:");
		expect(seen[1]).toBe("safe.txt:");
	});

	test("uses the trusted BunFile basename without adding a query", async () => {
		const directory = await mkdtemp(join(tmpdir(), "tracker-bunfile-"));
		try {
			const path = join(directory, "safe report.txt");
			await writeFile(path, "bytes");
			let requestPath = "";
			let requestQuery: unknown;
			let multipartName = "";
			const client = {
				request: async (
					request: string,
					options: RequestInit & { query?: unknown },
				) => {
					requestPath = request;
					requestQuery = options.query;
					multipartName =
						((options.body as FormData).get("file") as Blob & { name?: string })
							.name ?? "";
					return 1;
				},
			};
			await uploadTemporaryAttachment(Bun.file(path), {
				client: client as never,
			});
			expect(requestPath).toBe("/attachments/");
			expect(requestQuery).toBeUndefined();
			expect(multipartName).toBe("safe report.txt");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("preserves custom binary headers while forcing Accept", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-download-headers-"),
		);
		try {
			let headers: Headers | undefined;
			const client = {
				request: async (_path: string, options: { headers?: Headers }) => {
					headers = options.headers;
					return new Response("bytes");
				},
			};
			await downloadAttachment("I", "7", {
				client: client as never,
				filename: "x.txt",
				dir: directory,
				headers: { "X-Test": "yes" },
			});
			expect(headers?.get("X-Test")).toBe("yes");
			expect(headers?.get("Accept")).toBe("*/*");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("rejects tuple accessors before injected clients and preserves safe headers", async () => {
		let calls = 0;
		let getterCalls = 0;
		const client = {
			request: async () => {
				calls += 1;
				return [];
			},
		};
		const pair = ["x-test", "yes"] as string[];
		Object.defineProperty(pair, "0", {
			configurable: true,
			get: () => {
				getterCalls += 1;
				return "x-test";
			},
		});
		await expect(
			listAttachments("I", {
				client: client as never,
				headers: [pair] as never,
			}),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(getterCalls).toBe(0);
		expect(calls).toBe(0);

		const nullHeaders = Object.assign(Object.create(null), {
			"x-null": "ok",
		});
		await expect(
			listAttachments("I", {
				client: client as never,
				headers: [["x-pair", "yes"]],
			}),
		).resolves.toEqual([]);
		await expect(
			listAttachments("I", {
				client: client as never,
				headers: nullHeaders,
			}),
		).resolves.toEqual([]);
		expect(calls).toBe(2);
	});

	test("rejects unknown options before resolving configuration", async () => {
		await expect(listAttachments("I", { nope: true } as never)).rejects.toThrow(
			"Unknown List attachments options key",
		);
	});
});
