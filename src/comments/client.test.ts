import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { TrackerApiError } from "../tracker/request.ts";
import {
	addComment,
	deleteComment,
	editComment,
	listComments,
	TrackerCommentsClient,
} from "./client.ts";

type Call = { path: string; options: Record<string, unknown> };

const originalFetch = globalThis.fetch;
const config: TrackerConfig = {
	baseUrl: "https://tracker.example/v2",
	token: "secret-token",
	authType: "oauth",
	orgId: "org-1",
};

beforeEach(() => {
	globalThis.fetch = originalFetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function response(link?: string): Response {
	return new Response(null, {
		headers: link === undefined ? {} : { Link: link },
	});
}

describe("comments service", () => {
	test("uses exact mocked HTTP v3 requests and the injected config", async () => {
		const requests: Array<{
			url: string;
			method: string;
			body?: string;
			authorization?: string;
			org?: string;
		}> = [];
		globalThis.fetch = (async (input, init) => {
			requests.push({
				url: String(input),
				method: String(init?.method),
				authorization:
					new Headers(init?.headers).get("authorization") ?? undefined,
				org: new Headers(init?.headers).get("x-org-id") ?? undefined,
				...(typeof init?.body === "string" ? { body: init.body } : {}),
			});
			if (init?.method === "GET") {
				return new Response(JSON.stringify([{ id: "C", text: "listed" }]), {
					status: 200,
					headers: {
						"content-type": "application/json",
						Link: "</v3/issues/I/comments?page=2>; rel=next",
					},
				});
			}
			if (init?.method === "DELETE") return new Response(null, { status: 204 });
			return new Response(JSON.stringify({ id: "C", text: "saved" }), {
				status: init?.method === "POST" ? 201 : 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		await listComments("I", { config, limit: 1, expand: "html", id: "C" });
		await addComment("I", { text: "add", notifyFollowers: false }, { config });
		await editComment("I", "C", { text: "edit" }, { config });
		expect(await deleteComment("I", "C", { config })).toBeNull();
		expect(requests).toEqual([
			{
				url: "https://tracker.example/v3/issues/I/comments?perPage=1&expand=html&id=C",
				method: "GET",
				authorization: "OAuth secret-token",
				org: "org-1",
			},
			{
				url: "https://tracker.example/v3/issues/I/comments?isAddToFollowers=false",
				method: "POST",
				authorization: "OAuth secret-token",
				org: "org-1",
				body: JSON.stringify({ text: "add" }),
			},
			{
				url: "https://tracker.example/v3/issues/I/comments/C",
				method: "PATCH",
				authorization: "OAuth secret-token",
				org: "org-1",
				body: JSON.stringify({ text: "edit" }),
			},
			{
				url: "https://tracker.example/v3/issues/I/comments/C",
				method: "DELETE",
				authorization: "OAuth secret-token",
				org: "org-1",
			},
		]);
	});

	test("bounds explicit list retries to the shared two-retry cap", async () => {
		let attempts = 0;
		globalThis.fetch = (async () => {
			attempts += 1;
			if (attempts < 3)
				return new Response("busy", {
					status: 429,
					headers: { "retry-after": "0" },
				});
			return Response.json([{ id: "C", text: "ok" }]);
		}) as unknown as typeof fetch;
		await expect(
			listComments("I", { config, maxRetries: 99 }),
		).resolves.toEqual([{ id: "C", text: "ok" }]);
		expect(attempts).toBe(3);
	});

	test("does not retry 429/500 mutation failures and keeps errors credential-safe", async () => {
		for (const status of [429, 500]) {
			let attempts = 0;
			globalThis.fetch = (async () => {
				attempts += 1;
				return new Response("secret-token", { status });
			}) as unknown as typeof fetch;
			for (const operation of [
				() => addComment("I", { text: "x" }, { config }),
				() => editComment("I", "C", { text: "x" }, { config }),
				() => deleteComment("I", "C", { config }),
			]) {
				await expect(operation()).rejects.toMatchObject({ status });
			}
			expect(attempts).toBe(3);
		}
	});

	test("maps malformed and common HTTP responses without token leakage", async () => {
		for (const response of [
			new Response(JSON.stringify({ id: "C" }), { status: 200 }),
			new Response("secret-token", { status: 401 }),
			new Response("secret-token", { status: 404 }),
			new Response("secret-token", { status: 422 }),
		]) {
			globalThis.fetch = (async () => response) as unknown as typeof fetch;
			try {
				await addComment("I", { text: "x" }, { config });
				throw new Error("expected comment request to fail");
			} catch (error) {
				expect(error).toBeInstanceOf(TrackerApiError);
				expect((error as TrackerApiError).status).toBe(response.status);
				expect((error as TrackerApiError).responseBody).not.toContain(
					"secret-token",
				);
				expect(String(error)).not.toContain("secret-token");
			}
		}
	});

	test("rejects throwing service option accessors before client resolution", async () => {
		let getterCalls = 0;
		const options = {};
		Object.defineProperty(options, "limit", {
			get() {
				getterCalls += 1;
				throw new Error("must not read");
			},
			enumerable: true,
		});
		const client = {
			async request<_T>(_path: string, _options: Record<string, unknown>) {
				throw new Error("client must not run");
			},
		};
		Object.defineProperty(options, "client", {
			value: client,
			enumerable: true,
		});
		await expect(listComments("I", options as never)).rejects.toThrow(
			/data property/,
		);
		expect(getterCalls).toBe(0);

		const nested = { request: {} };
		Object.defineProperty(nested.request, "maxRetries", {
			get() {
				getterCalls += 1;
				throw new Error("must not read");
			},
			enumerable: true,
		});
		Object.defineProperty(nested, "client", {
			value: client,
			enumerable: true,
		});
		await expect(listComments("I", nested as never)).rejects.toThrow(
			/data property/,
		);
		expect(getterCalls).toBe(0);
	});

	test("strictly validates service controls, headers, and injected clients", async () => {
		let requestCalls = 0;
		const client = {
			request: async () => {
				requestCalls += 1;
				throw new Error("must not call");
			},
		};
		const secret = "header-secret";
		const nested = { request: { method: "GET", secret } };
		const nestedError = await listComments("I", {
			...nested,
			client,
		} as never).catch((error) => String(error));
		expect(nestedError).toContain("method");
		expect(nestedError).not.toContain(secret);
		expect(requestCalls).toBe(0);

		const symbol = Symbol("hidden-secret");
		const hidden = { client } as Record<PropertyKey, unknown>;
		Object.defineProperty(hidden, "unknown", {
			value: secret,
			enumerable: false,
		});
		hidden[symbol] = secret;
		await expect(listComments("I", hidden as never)).rejects.toThrow(/unknown/);
		expect(requestCalls).toBe(0);

		await expect(
			listComments("I", {
				client,
				headers: { "x-test": `bad\n${secret}` },
			} as never),
		).rejects.toThrow(/valid Tracker headers/);
		const headerError = await listComments("I", {
			client,
			headers: { "x-test": `bad\n${secret}` },
		} as never).catch((error) => String(error));
		expect(headerError).toContain("valid Tracker headers");
		expect(headerError).not.toContain(secret);

		let getterCalls = 0;
		const getterClient = { request() {} } as Record<string, unknown>;
		Object.defineProperty(getterClient, "request", {
			get() {
				getterCalls += 1;
				throw new Error("request getter secret");
			},
		});
		const ownGetterError = await addComment(
			"I",
			{ text: "x" },
			{ client: getterClient as never },
		).catch((error) => error);
		expect(ownGetterError).toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(String(ownGetterError)).not.toContain("request getter secret");
		expect(getterCalls).toBe(0);
		const prototype = {};
		Object.defineProperty(prototype, "baseUrl", {
			get() {
				getterCalls += 1;
				throw new Error("baseUrl getter secret");
			},
		});
		const inheritedGetterClient = Object.create(prototype) as Record<
			string,
			unknown
		>;
		inheritedGetterClient.request = () => undefined;
		const inheritedGetterError = await addComment(
			"I",
			{ text: "x" },
			{ client: inheritedGetterClient as never },
		).catch((error) => error);
		expect(inheritedGetterError).toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(String(inheritedGetterError)).not.toContain("baseUrl getter secret");
		expect(getterCalls).toBe(0);

		const malformed = { request: () => undefined, baseUrl: 7 };
		await expect(
			addComment("I", { text: "x" }, { client: malformed as never }),
		).rejects.toThrow(/optional string baseUrl/);

		const normal = new TrackerCommentsClient(config);
		expect(normal.baseUrl).toBe(config.baseUrl);
	});

	test("follows a relative Link from the actual response URL and stops at limit", async () => {
		const calls: Call[] = [];
		let page = 0;
		const client = {
			baseUrl: "https://tracker.example/v2",
			async request<T>(path: string, options: Record<string, unknown>) {
				calls.push({ path, options });
				page += 1;
				(options.onResponse as ((value: Response) => void) | undefined)?.(
					response(page === 1 ? "<?page=2&perPage=50>; rel=next" : undefined),
				);
				return [{ id: String(page), text: `comment-${page}` }] as T;
			},
		};

		const result = await listComments("ISSUE/1", { client, limit: 2 });
		expect(result).toHaveLength(2);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.path).toBe("/issues/ISSUE%2F1/comments");
		expect(calls[0]?.options).toMatchObject({
			method: "GET",
			version: "v3",
			query: { perPage: 2 },
		});
		expect(calls[1]?.path).toBe(
			"https://tracker.example/v3/issues/ISSUE%2F1/comments?page=2&perPage=50",
		);
	});

	test("rejects a pagination cycle", async () => {
		let page = 0;
		const client = {
			baseUrl: "https://tracker.example/v2",
			async request<T>(_path: string, options: Record<string, unknown>) {
				page += 1;
				(options.onResponse as ((value: Response) => void) | undefined)?.(
					response("</v3/issues/I/comments?page=1>; rel=next"),
				);
				return [{ id: String(page), text: "x" }] as T;
			},
		};
		await expect(listComments("I", { client, limit: 200 })).rejects.toThrow(
			/ cycle detected/,
		);
		expect(page).toBe(2);
	});

	test("uses v3 and never retries mutations", async () => {
		const calls: Call[] = [];
		const client = {
			async request<T>(path: string, options: Record<string, unknown>) {
				calls.push({ path, options });
				return (
					options.method === "DELETE" ? undefined : { id: "C", text: "ok" }
				) as T;
			},
		};
		await addComment("I", { text: "exact", notifyFollowers: true }, { client });
		await editComment("I", "C", { text: "changed" }, { client });
		await deleteComment("I", "C", { client });
		expect(calls.map((call) => call.options.method)).toEqual([
			"POST",
			"PATCH",
			"DELETE",
		]);
		expect(calls.every((call) => call.options.version === "v3")).toBe(true);
		expect(calls.every((call) => call.options.maxRetries === 0)).toBe(true);
		expect(calls[0]?.options).toMatchObject({
			query: { isAddToFollowers: true },
			body: { text: "exact" },
		});

		calls.length = 0;
		await addComment(
			"I",
			{ text: "silent", notifyFollowers: false },
			{ client },
		);
		expect(calls[0]?.options).toMatchObject({
			query: { isAddToFollowers: false },
		});
	});
});
