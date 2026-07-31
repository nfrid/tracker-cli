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
	test("supports own and class-prototype clients but not Object.prototype pollution", async () => {
		const originalRequest = Object.getOwnPropertyDescriptor(
			Object.prototype,
			"request",
		);
		const originalBaseUrl = Object.getOwnPropertyDescriptor(
			Object.prototype,
			"baseUrl",
		);
		let calls = 0;
		class Client {
			baseUrl = "https://tracker.test/v3";
			async request() {
				calls += 1;
				return [responseWorklog];
			}
		}
		try {
			await expect(
				listWorklogs("I", {
					client: { request: async () => [responseWorklog] } as never,
					limit: 1,
				}),
			).resolves.toHaveLength(1);
			await expect(
				listWorklogs("I", { client: new Client() as never, limit: 1 }),
			).resolves.toHaveLength(1);
			Object.defineProperty(Object.prototype, "request", {
				value: async () => {
					calls += 1;
					return [responseWorklog];
				},
				configurable: true,
			});
			Object.defineProperty(Object.prototype, "baseUrl", {
				value: "https://polluted.invalid",
				configurable: true,
			});
			await expect(
				listWorklogs("I", { client: {} as never, limit: 1 }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
			expect(calls).toBe(1);
		} finally {
			const polluted = Object.prototype as Record<string, unknown>;
			if (originalRequest === undefined) delete polluted.request;
			else Object.defineProperty(polluted, "request", originalRequest);
			if (originalBaseUrl === undefined) delete polluted.baseUrl;
			else Object.defineProperty(polluted, "baseUrl", originalBaseUrl);
		}
		expect(
			Object.getOwnPropertyDescriptor(Object.prototype, "request"),
		).toEqual(originalRequest);
		expect(
			Object.getOwnPropertyDescriptor(Object.prototype, "baseUrl"),
		).toEqual(originalBaseUrl);
	});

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

	test("retries list GET once for 429 and safely maps malformed schema", async () => {
		const originalFetch = globalThis.fetch;
		const config = {
			baseUrl: "https://tracker.test/v2",
			token: "secret",
			authType: "oauth",
			orgId: "org",
			statusMap: {},
		} as const;
		try {
			let attempts = 0;
			globalThis.fetch = (async () => {
				attempts += 1;
				if (attempts === 1)
					return new Response("busy", {
						status: 429,
						headers: { "retry-after": "0" },
					});
				return Response.json([responseWorklog]);
			}) as unknown as typeof fetch;
			expect(await listWorklogs("I", { config })).toHaveLength(1);
			expect(attempts).toBe(2);
			globalThis.fetch = (async () =>
				Response.json([{ id: "secret-body" }])) as unknown as typeof fetch;
			await expect(listWorklogs("I", { config })).rejects.toMatchObject({
				name: "TrackerApiError",
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("never retries mutation HTTP failures and honors a real aborted signal", async () => {
		const originalFetch = globalThis.fetch;
		const config = {
			baseUrl: "https://tracker.test/v2",
			token: "secret",
			authType: "oauth",
			orgId: "org",
			statusMap: {},
		} as const;
		try {
			for (const status of [429, 500]) {
				for (const operation of ["POST", "PATCH", "DELETE"] as const) {
					let fetches = 0;
					globalThis.fetch = (async () => {
						fetches += 1;
						return new Response("secret-body", { status });
					}) as unknown as typeof fetch;
					const result =
						operation === "POST"
							? addWorklog(
									"I",
									{ start: "2024-01-01T00:00:00Z", duration: "PT1H" },
									{ config },
								)
							: operation === "PATCH"
								? editWorklog("I", "1", { duration: "PT1H" }, { config })
								: deleteWorklog("I", "1", { config });
					await expect(result).rejects.toMatchObject({
						name: "TrackerApiError",
					});
					expect(fetches).toBe(1);
				}
			}
			let fetches = 0;
			globalThis.fetch = (async () => {
				fetches += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch;
			const controller = new AbortController();
			controller.abort();
			await expect(
				listWorklogs("I", { config, signal: controller.signal }),
			).rejects.toBeTruthy();
			expect(fetches).toBe(0);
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
		await expect(
			listWorklogs("I", { client, signal: {} as never }),
		).rejects.toMatchObject({ name: "CliError", code: "INVALID_ARGUMENT" });
		await expect(
			listWorklogs("I", { client, config: { token: "secret" } as never }),
		).rejects.toMatchObject({ name: "CliError", code: "INVALID_ARGUMENT" });
		expect(called).toBe(false);
	});

	test("accepts null-prototype service options, controls, config, and headers", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const client = {
			request: async (_path: string, options: Record<string, unknown>) => {
				calls.push(options);
				return [responseWorklog];
			},
		} as never;
		const options = Object.create(null) as Record<string, unknown>;
		const request = Object.create(null) as Record<string, unknown>;
		const controls = Object.create(null) as Record<string, unknown>;
		const headers = Object.create(null) as Record<string, string>;
		const config = Object.create(null) as Record<string, unknown>;
		headers["x-test"] = "yes";
		request.headers = headers;
		request.maxRetries = 1;
		controls.timeoutMs = 25;
		config.baseUrl = "https://tracker.test/v2";
		config.token = "secret";
		config.authType = "oauth";
		config.orgId = "org";
		config.statusMap = Object.create(null);
		options.client = client;
		options.request = request;
		options.controls = controls;
		options.config = config;
		await expect(listWorklogs("I", options as never)).resolves.toHaveLength(1);
		expect(calls[0]).toMatchObject({ maxRetries: 1, timeoutMs: 25, headers });
	});

	test("reads only own nested control properties despite prototype pollution", async () => {
		const pollutedPrototype = Object.prototype as Record<string, unknown>;
		const originals = {
			maxRetries: pollutedPrototype.maxRetries,
			timeoutMs: pollutedPrototype.timeoutMs,
			signal: pollutedPrototype.signal,
		};
		pollutedPrototype.maxRetries = 1;
		pollutedPrototype.timeoutMs = 1;
		pollutedPrototype.signal = {};
		const calls: Array<Record<string, unknown>> = [];
		const client = {
			request: async (_path: string, options: Record<string, unknown>) => {
				calls.push(options);
				return [responseWorklog];
			},
		} as never;
		try {
			await listWorklogs("I", { client, request: {} });
			expect(Object.hasOwn(calls[0] ?? {}, "maxRetries")).toBe(true);
			expect(calls[0]?.maxRetries).toBe(2);
			expect(Object.hasOwn(calls[0] ?? {}, "timeoutMs")).toBe(false);
			expect(Object.hasOwn(calls[0] ?? {}, "signal")).toBe(false);
		} finally {
			for (const [key, value] of Object.entries(originals)) {
				if (value === undefined) delete pollutedPrototype[key];
				else pollutedPrototype[key] = value;
			}
		}
	});
});
