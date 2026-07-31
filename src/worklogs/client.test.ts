import { describe, expect, test } from "bun:test";
import {
	addWorklog,
	deleteWorklog,
	editWorklog,
	listWorklogs,
	searchWorklogs,
} from "./client.ts";

const responseWorklog = {
	id: "1",
	start: "2024-01-01T00:00:00Z",
	duration: "PT1H",
};

describe("worklog service adapter", () => {
	test("uses one request, caps reads, and marks search as safe", async () => {
		const calls: Array<{ path: string; options: Record<string, unknown> }> = [];
		const client = {
			request: async (path: string, options: Record<string, unknown>) => {
				calls.push({ path, options });
				if (options.method === "GET") return [responseWorklog, responseWorklog];
				return [responseWorklog, responseWorklog];
			},
		} as never;
		expect(await listWorklogs("I", { client, limit: 1 })).toHaveLength(1);
		expect(
			await searchWorklogs({ createdBy: "alice" }, { client, limit: 1 }),
		).toHaveLength(1);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.options).toMatchObject({
			method: "GET",
			version: "v3",
			maxRetries: 2,
		});
		expect(calls[1]?.options).toMatchObject({
			method: "POST",
			version: "v3",
			maxRetries: 2,
			retrySafeRead: true,
			body: { createdBy: "alice" },
		});
	});

	test("forces zero retries for all mutations and normalizes delete", async () => {
		const calls: Array<{ path: string; options: Record<string, unknown> }> = [];
		const client = {
			request: async (path: string, options: Record<string, unknown>) => {
				calls.push({ path, options });
				if (options.method === "DELETE")
					return new Response(null, { status: 204 });
				return responseWorklog;
			},
		} as never;
		await addWorklog(
			"I",
			{ start: "2024-01-01T00:00:00Z", duration: "PT1H" },
			{ client, maxRetries: 99 },
		);
		await editWorklog("I", "1", { duration: "PT2H" }, { client });
		expect(await deleteWorklog("I", "1", { client })).toBeNull();
		expect(calls.map((call) => call.options)).toEqual([
			expect.objectContaining({ method: "POST", maxRetries: 0 }),
			expect.objectContaining({ method: "PATCH", maxRetries: 0 }),
			expect.objectContaining({ method: "DELETE", maxRetries: 0 }),
		]);
	});

	test("uses exact mocked HTTP v3 requests, auth, statuses, and retries", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{
			url: string;
			method: string;
			body?: string;
			auth?: string;
		}> = [];
		let searchAttempts = 0;
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				url: String(input),
				method: request.method,
				body: init?.body === undefined ? undefined : String(init.body),
				auth: request.headers.get("authorization") ?? undefined,
			});
			if (request.url.endsWith("/worklog/_search")) {
				searchAttempts += 1;
				if (searchAttempts === 1)
					return new Response("busy", {
						status: 429,
						headers: { "retry-after": "0" },
					});
				return Response.json([responseWorklog]);
			}
			if (request.method === "GET") return Response.json([responseWorklog]);
			if (request.method === "DELETE")
				return new Response(null, { status: 204 });
			return Response.json(responseWorklog, {
				status: request.method === "POST" ? 201 : 200,
			});
		}) as typeof fetch;
		try {
			const config = {
				baseUrl: "https://tracker.test/v2",
				token: "secret",
				authType: "oauth",
				orgId: "org",
				statusMap: {},
			} as const;
			await listWorklogs("I/Q", { config, limit: 1 });
			await searchWorklogs({ createdBy: "alice" }, { config, limit: 1 });
			await addWorklog(
				"I/Q",
				{ start: "2024-01-01T00:00:00Z", duration: "PT1H" },
				{ config },
			);
			await editWorklog("I/Q", "r 1", { duration: "PT2H" }, { config });
			await deleteWorklog("I/Q", "r 1", { config });
			expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
				"GET https://tracker.test/v3/issues/I%2FQ/worklog",
				"POST https://tracker.test/v3/worklog/_search",
				"POST https://tracker.test/v3/worklog/_search",
				"POST https://tracker.test/v3/issues/I%2FQ/worklog",
				"PATCH https://tracker.test/v3/issues/I%2FQ/worklog/r%201",
				"DELETE https://tracker.test/v3/issues/I%2FQ/worklog/r%201",
			]);
			expect(calls[0]?.auth).toBe("OAuth secret");
			expect(JSON.parse(calls[3]?.body ?? "{}")).toEqual({
				start: "2024-01-01T00:00:00Z",
				duration: "PT1H",
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("validates options before resolving a client or config", async () => {
		let called = false;
		const client = {
			request: async () => {
				called = true;
				return [];
			},
		} as never;
		await expect(
			listWorklogs("I", {
				client,
				comments: "not an allowed option",
			} as never),
		).rejects.toThrow();
		expect(called).toBe(false);
	});
});
