import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
			const form = body as FormData;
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

	test("rejects unknown options before resolving configuration", async () => {
		await expect(listAttachments("I", { nope: true } as never)).rejects.toThrow(
			"Unknown List attachments options key",
		);
	});
});
