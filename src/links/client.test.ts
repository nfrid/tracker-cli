import { describe, expect, test } from "bun:test";
import { addIssueLink, deleteIssueLink, listIssueLinks } from "./index.ts";

const link = {
	id: "1",
	type: { id: "relates", name: "unknown" },
	direction: "outward" as const,
	object: { id: "2", key: "Q-2", custom: { keep: true } },
	unknown: ["preserved"],
};

const config = {
	baseUrl: "https://tracker.test/v2",
	token: "secret-token",
	authType: "oauth" as const,
	orgId: "org",
	statusMap: {},
};

describe("issue links service adapter", () => {
	test("uses v3, exact paths/body, preserves unknown fields, and slices one GET", async () => {
		const calls: Array<{ path: string; options: Record<string, unknown> }> = [];
		const client = {
			request: async (path: string, options: Record<string, unknown>) => {
				calls.push({ path, options });
				if (options.method === "GET") return [link, { ...link, id: "2" }];
				if (options.method === "POST") return link;
				return new Response(null, { status: 204 });
			},
		} as never;
		expect(await listIssueLinks("Q/1", { client, limit: 1 })).toEqual([link]);
		expect(
			await addIssueLink(
				"Q/1",
				{ relationship: "relates", issue: "Q/2" },
				{ client },
			),
		).toEqual(link);
		expect(await deleteIssueLink("Q/1", "x/y", { client })).toBeNull();
		expect(
			calls.map(({ path, options }) => [
				path,
				options.method,
				options.version,
				options.maxRetries,
			]),
		).toEqual([
			["/issues/Q%2F1/links", "GET", "v3", 2],
			["/issues/Q%2F1/links", "POST", "v3", 0],
			["/issues/Q%2F1/links/x%2Fy", "DELETE", "v3", 0],
		]);
		expect(calls[1]?.options.body).toEqual({
			relationship: "relates",
			issue: "Q/2",
		});
	});

	test("accepts null-prototype controls/headers and bounds requested reads", async () => {
		const controls = Object.create(null) as Record<string, unknown>;
		controls.maxRetries = 99;
		controls.headers = Object.assign(Object.create(null), { "x-test": "ok" });
		let received: Record<string, unknown> | undefined;
		const client = {
			request: async (_path: string, options: Record<string, unknown>) => {
				received = options;
				return [link];
			},
		} as never;
		await listIssueLinks("Q", { client, controls: controls as never });
		expect(received).toMatchObject({
			maxRetries: 2,
			headers: { "x-test": "ok" },
		});
		const validPairs: Array<[string, string]> = [["x-pair", "yes"]];
		await expect(
			listIssueLinks("Q", { client, headers: validPairs }),
		).resolves.toHaveLength(1);
		const sparse: Array<[string, string]> = [];
		sparse.length = 1;
		const accessor: Array<[string, string]> = [["x", "ok"]];
		Object.defineProperty(accessor, "0", { get: () => ["x", "ok"] });
		const custom: Array<[string, string]> = [["x", "ok"]];
		Object.defineProperty(custom, "extra", { value: "bad", enumerable: true });
		for (const headers of [sparse, accessor, custom])
			await expect(
				listIssueLinks("Q", { client, headers }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	});

	test("supports own and class clients but rejects Object.prototype pollution", async () => {
		let calls = 0;
		class Client {
			request() {
				calls += 1;
				return [link];
			}
		}
		await expect(
			listIssueLinks("Q", { client: new Client() as never }),
		).resolves.toHaveLength(1);
		const original = Object.getOwnPropertyDescriptor(
			Object.prototype,
			"request",
		);
		try {
			Object.defineProperty(Object.prototype, "request", {
				value: () => [link],
				configurable: true,
			});
			await expect(
				listIssueLinks("Q", { client: {} as never }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		} finally {
			if (original)
				Object.defineProperty(Object.prototype, "request", original);
			else delete (Object.prototype as Record<string, unknown>).request;
		}
		expect(calls).toBe(1);
	});

	test("rejects malformed options/config/headers before the injected client runs", async () => {
		let calls = 0;
		const client = {
			request: async () => {
				calls += 1;
				return [link];
			},
		} as never;
		for (const options of [
			{ client, extra: true },
			{ client, signal: {} },
			{ client, maxRetries: -1 },
			{ client, headers: { toJSON: "bad" } },
			{ client, baseUrl: "https://unused.test" },
			{ client, config: { ...config, token: "" } },
		])
			await expect(listIssueLinks("Q", options as never)).rejects.toMatchObject(
				{ code: "INVALID_ARGUMENT" },
			);
		expect(calls).toBe(0);
	});

	test("maps malformed response safely and never retries mutation requests", async () => {
		let calls = 0;
		const client = {
			request: async (_path: string, options: Record<string, unknown>) => {
				calls += 1;
				if (options.method === "POST")
					return {
						id: "1",
						type: {},
						direction: "outward",
						object: { id: "2", key: "Q" },
					};
				return [];
			},
		} as never;
		await expect(
			addIssueLink("Q", { relationship: "relates", issue: "Q2" }, { client }),
		).rejects.toMatchObject({ code: "API_ERROR" });
		expect(calls).toBe(1);
	});

	test("uses actual v3 fetch auth and retries GET but not POST/DELETE", async () => {
		const originalFetch = globalThis.fetch;
		const seen: Array<{
			url: string;
			method: string;
			auth: string | null;
			pair: string | null;
		}> = [];
		let getAttempts = 0;
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			seen.push({
				url: request.url,
				method: request.method,
				auth: request.headers.get("authorization"),
				pair: request.headers.get("x-pair"),
			});
			if (request.method === "GET" && getAttempts++ === 0)
				return new Response("busy", {
					status: 429,
					headers: { "retry-after": "0" },
				});
			if (request.method === "DELETE")
				return new Response("busy", { status: 500 });
			if (request.method === "GET") return Response.json([link]);
			return Response.json(link, {
				status: request.method === "POST" ? 201 : 200,
			});
		}) as typeof fetch;
		try {
			await expect(
				listIssueLinks("Q/1", {
					config,
					headers: [["x-pair", "yes"]],
				}),
			).resolves.toHaveLength(1);
			await expect(
				addIssueLink(
					"Q/1",
					{ relationship: "relates", issue: "Q/2" },
					{ config },
				),
			).resolves.toEqual(link);
			await expect(
				deleteIssueLink("Q/1", "1", { config }),
			).rejects.toMatchObject({ status: 500 });
			expect(seen.map((item) => `${item.method} ${item.url}`)).toEqual([
				"GET https://tracker.test/v3/issues/Q%2F1/links",
				"GET https://tracker.test/v3/issues/Q%2F1/links",
				"POST https://tracker.test/v3/issues/Q%2F1/links",
				"DELETE https://tracker.test/v3/issues/Q%2F1/links/1",
			]);
			expect(seen[0]?.auth).toBe("OAuth secret-token");
			expect(seen[0]?.pair).toBe("yes");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("never retries POST or DELETE after 429/500", async () => {
		const originalFetch = globalThis.fetch;
		const calls: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push(request.method);
			return new Response("secret-token in body", {
				status: request.method === "POST" ? 429 : 500,
				headers: { "retry-after": "0" },
			});
		}) as typeof fetch;
		try {
			await expect(
				addIssueLink("Q", { relationship: "relates", issue: "Q2" }, { config }),
			).rejects.toMatchObject({ status: 429 });
			await expect(deleteIssueLink("Q", "1", { config })).rejects.toMatchObject(
				{ status: 500 },
			);
			expect(calls).toEqual(["POST", "DELETE"]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("honors a pre-aborted signal without fetching or retrying", async () => {
		const originalFetch = globalThis.fetch;
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json([link]);
		}) as unknown as typeof fetch;
		const controller = new AbortController();
		controller.abort();
		try {
			await expect(
				listIssueLinks("Q", { config, signal: controller.signal }),
			).rejects.toMatchObject({ code: "ABORTED" });
			expect(calls).toBe(0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
