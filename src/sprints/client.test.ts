import { describe, expect, test } from "bun:test";
import {
	clearIssueSprints,
	getSprint,
	listBoardSprints,
	replaceIssueSprints,
} from "./index.ts";

const config = {
	baseUrl: "https://tracker.test/v2",
	token: "secret-token",
	authType: "oauth" as const,
	orgId: "org",
	statusMap: {},
};

describe("sprint service adapter", () => {
	test("uses exact v3 paths, auth, body, local cap, and no query", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{
			url: string;
			method: string;
			body: string;
			auth: string | null;
		}> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				url: request.url,
				method: request.method,
				body: await request.text(),
				auth: request.headers.get("authorization"),
			});
			if (request.method === "GET" && request.url.includes("/boards/"))
				return Response.json([{ id: 1 }, { id: "2" }]);
			if (request.method === "GET")
				return Response.json({ id: 3, name: "keep" });
			return Response.json({ key: "ISS-1" });
		}) as typeof fetch;
		try {
			expect(await listBoardSprints("board/x", { config, limit: 1 })).toEqual([
				{ id: 1 },
			]);
			expect(await getSprint("sprint/x", { config })).toEqual({
				id: 3,
				name: "keep",
			});
			expect(
				await replaceIssueSprints("ISS/1", ["3", "2"], { config }),
			).toEqual({ key: "ISS-1" });
			expect(await clearIssueSprints("ISS/1", { config })).toEqual({
				key: "ISS-1",
			});
			expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
				"GET https://tracker.test/v3/boards/board%2Fx/sprints",
				"GET https://tracker.test/v3/sprints/sprint%2Fx",
				"PATCH https://tracker.test/v3/issues/ISS%2F1",
				"PATCH https://tracker.test/v3/issues/ISS%2F1",
			]);
			expect(calls[2]?.body).toBe('{"sprint":[{"id":"3"},{"id":"2"}]}');
			expect(calls[3]?.body).toBe('{"sprint":[]}');
			expect(calls.every((call) => call.auth === "OAuth secret-token")).toBe(
				true,
			);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("bounds GET retries and never retries PATCH", async () => {
		const originalFetch = globalThis.fetch;
		let getCalls = 0;
		let patchCalls = 0;
		globalThis.fetch = (async (_input, init) => {
			if (init?.method === "GET") {
				getCalls += 1;
				if (getCalls < 3)
					return new Response("busy", {
						status: getCalls === 1 ? 429 : 500,
						headers: { "retry-after": "0" },
					});
				return Response.json([{ id: 1 }]);
			}
			patchCalls += 1;
			return new Response("failure", { status: 500 });
		}) as typeof fetch;
		try {
			await expect(listBoardSprints(1, { config })).resolves.toEqual([
				{ id: 1 },
			]);
			await expect(
				replaceIssueSprints("I", ["1"], { config }),
			).rejects.toMatchObject({ status: 500 });
			expect(getCalls).toBe(3);
			expect(patchCalls).toBe(1);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("rejects malformed injected data and pre-aborted requests safely", async () => {
		let calls = 0;
		const client = {
			request: async () => {
				calls += 1;
				return [{ id: 1 }, { id: 2 }];
			},
		} as never;
		await expect(listBoardSprints(1, { client, limit: 1 })).resolves.toEqual([
			{ id: 1 },
		]);
		const sparse: unknown[] = [];
		sparse.length = 1;
		await expect(
			listBoardSprints(1, { client: { request: async () => sparse } as never }),
		).rejects.toMatchObject({ code: "API_ERROR" });
		await expect(
			listBoardSprints(1, { client, headers: { Authorization: "bad" } }),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		const controller = new AbortController();
		controller.abort();
		await expect(
			listBoardSprints(1, { config, signal: controller.signal }),
		).rejects.toMatchObject({ code: "ABORTED" });
		expect(calls).toBe(1);
	});
});
