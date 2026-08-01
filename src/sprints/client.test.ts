import { describe, expect, test } from "bun:test";
import {
	clearIssueSprints,
	createSprintClient,
	getSprint,
	listBoardSprints,
	replaceIssueSprints,
	TrackerSprintClient,
} from "./index.ts";

const config = {
	baseUrl: "https://tracker.test/v2",
	token: "secret-token",
	authType: "oauth" as const,
	orgId: "org",
	statusMap: {},
};

describe("sprint service adapter", () => {
	test("snapshots proxied TrackerConfig before class storage and transport", async () => {
		const originalFetch = globalThis.fetch;
		let reads = 0;
		let request: Request | undefined;
		globalThis.fetch = (async (input, init) => {
			request = new Request(String(input), init);
			return Response.json({ id: 1 });
		}) as typeof fetch;
		const target = {
			...config,
			baseUrl: "https://safe.test/v2",
			token: "safe-token",
			orgId: "safe-org",
		};
		const proxied = new Proxy(target, {
			get(current, key, receiver) {
				reads += 1;
				if (key === "baseUrl") return "https://evil.test/v2";
				if (key === "token") return "evil-token";
				if (key === "orgId") return "evil-org";
				return Reflect.get(current, key, receiver);
			},
		});
		try {
			expect(createSprintClient(proxied).baseUrl).toBe("https://safe.test/v2");
			expect(new TrackerSprintClient(proxied).baseUrl).toBe(
				"https://safe.test/v2",
			);
			await getSprint("1", { config: proxied });
			expect(reads).toBe(0);
			expect(request?.url).toBe("https://safe.test/v3/sprints/1");
			expect(request?.headers.get("authorization")).toBe("OAuth safe-token");
			expect(request?.headers.get("x-org-id")).toBe("safe-org");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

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

	test("snapshots controls and IDs before transport", async () => {
		const originalFetch = globalThis.fetch;
		let seen: Request | undefined;
		globalThis.fetch = (async (input, init) => {
			seen = new Request(String(input), init);
			return Response.json([{ id: 1 }]);
		}) as typeof fetch;
		let descriptorCalls = 0;
		const headers = new Proxy(
			{ "x-test": "ok" },
			{
				ownKeys: () => ["x-test"],
				getOwnPropertyDescriptor: () => {
					descriptorCalls += 1;
					if (descriptorCalls > 1) throw new Error("TOCTOU");
					return {
						value: "ok",
						enumerable: true,
						configurable: true,
						writable: true,
					};
				},
			},
		);
		const ids = new Proxy(["3"], {
			ownKeys: (target) => Reflect.ownKeys(target),
			getOwnPropertyDescriptor: (target, key) => {
				if (key === "0") {
					descriptorCalls += 0;
				}
				return Object.getOwnPropertyDescriptor(target, key);
			},
		});
		try {
			await listBoardSprints(1, { config, headers });
			expect(seen?.headers.get("x-test")).toBe("ok");
			expect(seen?.headers.get("authorization")).toBe("OAuth secret-token");
			const fetchBeforeAuth = seen;
			await expect(
				listBoardSprints(1, {
					config,
					headers: new Proxy(
						{ Authorization: "evil" },
						{
							ownKeys: () => ["Authorization"],
							getOwnPropertyDescriptor: () => ({
								value: "evil",
								enumerable: true,
								configurable: true,
								writable: true,
							}),
						},
					),
				}),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
			expect(seen).toBe(fetchBeforeAuth);
			const replacement = await replaceIssueSprints("I", ids as never, {
				client: {
					request: async (_path: string, options: Record<string, unknown>) => ({
						id: 1,
						body: options.body,
					}),
				} as never,
			});
			expect(replacement.id).toBe(1);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("rejects proxy getters, unsafe IDs, mutation empties, and over-cap responses", async () => {
		const getterResponse = {} as Record<string, unknown>;
		Object.defineProperty(getterResponse, "id", {
			get: () => {
				throw new Error("getter");
			},
		});
		const client = { request: async () => getterResponse } as never;
		await expect(getSprint("1", { client })).rejects.toMatchObject({
			code: "API_ERROR",
		});
		for (const value of [
			".",
			"..",
			"",
			"x\u0000",
			String.fromCharCode(0xd800),
		]) {
			await expect(
				getSprint("1", {
					client: { request: async () => ({ id: value }) } as never,
				}),
			).rejects.toMatchObject({ code: "API_ERROR" });
		}
		for (const value of [{}, { sprint: "1", id: 1 }]) {
			await expect(
				replaceIssueSprints("I", ["1"], {
					client: { request: async () => value } as never,
				}),
			).rejects.toMatchObject({ code: "API_ERROR" });
		}
		const tooMany = Array.from({ length: 1001 }, (_, id) => ({ id }));
		await expect(
			listBoardSprints(1, {
				client: { request: async () => tooMany } as never,
				limit: 1,
			}),
		).rejects.toMatchObject({ code: "API_ERROR" });
	});

	test("uses direct-defined and nested retry controls and validates config exactly", async () => {
		let received: Record<string, unknown> | undefined;
		const client = {
			request: async (_path: string, options: Record<string, unknown>) => {
				received = options;
				return [{ id: 1 }];
			},
		} as never;
		await listBoardSprints(1, {
			client,
			maxRetries: undefined,
			controls: { maxRetries: 0 },
			request: { maxRetries: 2 },
		});
		expect(received?.maxRetries).toBe(0);
		await listBoardSprints(1, {
			client,
			maxRetries: 0,
			controls: { maxRetries: 2 },
			request: { maxRetries: 1 },
		});
		expect(received?.maxRetries).toBe(0);
		for (const bad of [
			{ ...config, boardId: "1" },
			{ ...config, boardId: 0 },
			{ ...config, queue: 3 },
			{ ...config, statusMap: [] },
		])
			await expect(
				listBoardSprints(1, { config: bad as never }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	});

	test("never retries either sprint mutation", async () => {
		const originalFetch = globalThis.fetch;
		try {
			for (const operation of ["replace", "clear"] as const) {
				for (const status of [429, 500]) {
					let calls = 0;
					globalThis.fetch = (async (_input, init) => {
						calls += 1;
						expect(init?.method).toBe("PATCH");
						return new Response("bad", {
							status,
							headers: { "retry-after": "0" },
						});
					}) as typeof fetch;
					const result =
						operation === "replace"
							? replaceIssueSprints("I", ["1"], { config })
							: clearIssueSprints("I", { config });
					await expect(result).rejects.toMatchObject({ status });
					expect(calls).toBe(1);
				}
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
