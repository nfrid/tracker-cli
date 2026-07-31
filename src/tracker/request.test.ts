import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import type { TrackerConfig } from "../config.ts";
import {
	buildTrackerUrl,
	request,
	TrackerApiError,
	type TrackerRequestOptions,
} from "./request.ts";

const config: TrackerConfig = {
	authType: "oauth",
	baseUrl: "https://tracker.example/v2",
	cloudOrgId: undefined,
	orgId: "org-1",
	token: "secret-token",
};

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("Tracker request layer", () => {
	test("sends GET query parameters, auth, and custom headers and parses a schema", async () => {
		let receivedRequest: Request | undefined;
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			receivedRequest = new Request(String(input), init);
			return Response.json({ id: "issue-1" });
		}) as unknown as typeof fetch;

		const result = await request(config, "/issues", {
			query: { page: 2, include: ["comments", "links"], omit: null },
			headers: { "X-Test": "yes" },
			schema: z.object({ id: z.string() }),
		});

		expect(result).toEqual({ id: "issue-1" });
		expect(receivedRequest?.method).toBe("GET");
		expect(receivedRequest?.url).toBe(
			"https://tracker.example/v2/issues?page=2&include=comments&include=links",
		);
		expect(receivedRequest?.headers.get("authorization")).toBe(
			"OAuth secret-token",
		);
		expect(receivedRequest?.headers.get("x-org-id")).toBe("org-1");
		expect(receivedRequest?.headers.get("x-test")).toBe("yes");
		expect(receivedRequest?.body).toBeNull();
	});

	test("keeps credentials on same-origin absolute URLs only", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			requests.push(new Request(String(input), init));
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		await request(config, "https://tracker.example/v2/absolute", {
			schema: z.object({ ok: z.boolean() }),
		});
		await request(config, "https://other.example/resource", {
			schema: z.object({ ok: z.boolean() }),
		});
		await request(config, "https://other.example/resource", {
			headers: {
				Authorization: "Explicit external credential",
				"X-Cloud-Org-ID": "explicit-org",
			},
			schema: z.object({ ok: z.boolean() }),
		});

		expect(requests[0]?.headers.get("authorization")).toBe(
			"OAuth secret-token",
		);
		expect(requests[0]?.headers.get("x-org-id")).toBe("org-1");
		expect(requests[1]?.headers.get("authorization")).toBeNull();
		expect(requests[1]?.headers.get("x-org-id")).toBeNull();
		expect(requests[2]?.headers.get("authorization")).toBe(
			"Explicit external credential",
		);
		expect(requests[2]?.headers.get("x-cloud-org-id")).toBe("explicit-org");
	});

	test("accepts a broadly typed exported options variable", async () => {
		globalThis.fetch = (async () =>
			Response.json({ id: "issue-1" })) as unknown as typeof fetch;
		const options: TrackerRequestOptions = {
			method: "GET",
			schema: z.object({ id: z.string() }),
		};
		const broadResult: unknown | Response | undefined = await request(
			config,
			"/issues/BTB-1",
			options,
		);
		const specificResult: { id: string } = await request(
			config,
			"/issues/BTB-1",
			{ schema: z.object({ id: z.string() }) },
		);

		expect(broadResult).toEqual({ id: "issue-1" });
		expect(specificResult).toEqual({ id: "issue-1" });
	});

	test("selects requested versions while preserving proxy prefixes", () => {
		const proxyConfig = {
			...config,
			baseUrl: "https://tracker.example/proxy/v2/",
		};
		const rootConfig = { ...config, baseUrl: "https://tracker.example/" };

		expect(buildTrackerUrl(rootConfig, "/issues").href).toBe(
			"https://tracker.example/issues",
		);
		expect(buildTrackerUrl(rootConfig, "/issues", {}, "v3").href).toBe(
			"https://tracker.example/v3/issues",
		);

		expect(buildTrackerUrl(config, "/issues", {}, "v3").href).toBe(
			"https://tracker.example/v3/issues",
		);
		expect(buildTrackerUrl(proxyConfig, "/issues", {}, "v3").href).toBe(
			"https://tracker.example/proxy/v3/issues",
		);
		expect(
			buildTrackerUrl(proxyConfig, "/issues", {}, { version: "v3" }).href,
		).toBe("https://tracker.example/proxy/v3/issues");
		expect(buildTrackerUrl(proxyConfig, "/issues").href).toBe(
			"https://tracker.example/proxy/v2/issues",
		);
		expect(
			buildTrackerUrl(config, "https://other.example/v2/issues", {}, "v3").href,
		).toBe("https://other.example/v2/issues");
	});

	test("sends FormData with a fetch-generated multipart boundary", async () => {
		let receivedRequest: Request | undefined;
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			receivedRequest = new Request(String(input), init);
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		const form = new FormData();
		form.set("summary", "New issue");
		await request(config, "/issues", {
			method: "POST",
			body: form,
			schema: z.object({ ok: z.boolean() }),
		});

		expect(receivedRequest?.headers.get("content-type")).toMatch(
			/^multipart\/form-data; boundary=/,
		);
		expect((await receivedRequest?.formData())?.get("summary")).toBe(
			"New issue",
		);
	});

	test("sends Blob raw and does not retry raw bodies", async () => {
		let attempts = 0;
		let receivedRequest: Request | undefined;
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			attempts += 1;
			receivedRequest = new Request(String(input), init);
			return new Response("no retry", {
				status: 429,
				headers: { "Retry-After": "0" },
			});
		}) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/upload", {
				method: "POST",
				rawBody: new Blob(["binary"], { type: "application/octet-stream" }),
				retrySafeRead: true,
			}),
		);

		expect(error.status).toBe(429);
		expect(attempts).toBe(1);
		expect(receivedRequest?.headers.get("content-type")).toBe(
			"application/octet-stream",
		);
		expect(await receivedRequest?.text()).toBe("binary");
	});

	test("rejects ambiguous JSON and raw body options before fetch", async () => {
		let attempts = 0;
		globalThis.fetch = (async () => {
			attempts += 1;
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/upload", {
				method: "POST",
				body: { metadata: true },
				rawBody: new Blob(["binary"]),
			}),
		);

		expect(error.message).toContain("cannot combine JSON and raw bodies");
		expect(attempts).toBe(0);
	});

	test("keeps binary responses on the raw Response path", async () => {
		globalThis.fetch = (async () =>
			new Response(new Uint8Array([0, 1, 255]), {
				headers: { "Content-Type": "application/octet-stream" },
			})) as unknown as typeof fetch;

		const response = await request(config, "/download");
		expect(response).toBeInstanceOf(Response);
		expect([
			...new Uint8Array(await (response as Response).arrayBuffer()),
		]).toEqual([0, 1, 255]);
	});

	test("sends a JSON body for POST and PATCH requests", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			const receivedRequest = new Request(String(input), init);
			requests.push(receivedRequest);
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		await request(config, "/issues", {
			method: "POST",
			body: { summary: "New issue" },
			schema: z.object({ ok: z.boolean() }),
		});
		await request(config, "/issues/BTB-1", {
			method: "PATCH",
			body: { summary: "Updated issue" },
			schema: z.object({ ok: z.boolean() }),
		});

		expect(requests.map((item) => item.method)).toEqual(["POST", "PATCH"]);
		expect(await requests[0]?.json()).toEqual({ summary: "New issue" });
		expect(await requests[1]?.json()).toEqual({ summary: "Updated issue" });
		expect(requests[0]?.headers.get("content-type")).toBe("application/json");
	});

	test("treats an explicitly allowed empty response as undefined", async () => {
		globalThis.fetch = (async () =>
			new Response(null, { status: 204 })) as unknown as typeof fetch;

		const result = await request(config, "/issues/BTB-1", {
			method: "PATCH",
			allowEmpty: true,
			schema: z.object({ id: z.string() }),
		});

		expect(result).toBeUndefined();
	});

	test("rejects an unexpected empty response as INVALID_RESPONSE", async () => {
		globalThis.fetch = (async () =>
			new Response(null, { status: 204 })) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/issues/BTB-1", {
				method: "PATCH",
				schema: z.object({ id: z.string() }),
			}),
		);

		expect(error.code).toBe("INVALID_RESPONSE");
		expect(error.status).toBe(204);
	});

	test("normalizes malformed JSON without exposing the token", async () => {
		globalThis.fetch = (async () =>
			new Response(`not-json ${config.token}`, {
				status: 200,
			})) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/issues/BTB-1", {
				schema: z.object({ id: z.string() }),
			}),
		);

		expect(error.code).toBe("PARSE_ERROR");
		expect(error.status).toBe(200);
		expect(error.responseBody).toContain("[REDACTED]");
		expect(`${error.message} ${error.responseBody}`).not.toContain(
			config.token,
		);
	});

	test("normalizes a valid JSON response that fails its schema", async () => {
		globalThis.fetch = (async () =>
			Response.json({ id: 42 })) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/issues/BTB-1", {
				schema: z.object({ id: z.string() }),
			}),
		);

		expect(error.code).toBe("INVALID_RESPONSE");
		expect(error.status).toBe(200);
		expect(error.responseBody).toBe('{"id":42}');
	});

	test.each([
		401, 403, 404, 422, 429, 500,
	])("normalizes HTTP %d responses", async (status) => {
		globalThis.fetch = (async () =>
			new Response(`failure ${config.token}`, {
				status,
				statusText: "Tracker failure",
			})) as unknown as typeof fetch;

		const error = await requestError(() => request(config, "/issues"));

		expect(error).toBeInstanceOf(TrackerApiError);
		expect(error.code).toBe("HTTP_ERROR");
		expect(error.status).toBe(status);
		expect(`${error.message} ${error.responseBody}`).not.toContain(
			config.token,
		);
	});

	test("times out a fetch that does not settle", async () => {
		globalThis.fetch = (() =>
			new Promise<Response>(() => {})) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/slow", { timeoutMs: 5 }),
		);

		expect(error.code).toBe("TIMEOUT");
		expect(error.message).toContain("timed out");
	});

	test("honors an external AbortSignal", async () => {
		globalThis.fetch = (() =>
			new Promise<Response>(() => {})) as unknown as typeof fetch;
		const controller = new AbortController();
		const pending = requestError(() =>
			request(config, "/slow", { signal: controller.signal }),
		);

		controller.abort();
		const error = await pending;

		expect(error.code).toBe("ABORTED");
	});

	test("retries a bounded Retry-After response for GET only", async () => {
		let attempts = 0;
		globalThis.fetch = (async () => {
			attempts += 1;
			if (attempts === 1) {
				return new Response("try again", {
					status: 429,
					headers: { "Retry-After": "10" },
				});
			}
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		const startedAt = Date.now();
		const result = await request(config, "/issues", {
			maxRetries: 1,
			maxRetryDelayMs: 1,
			schema: z.object({ ok: z.boolean() }),
		});

		expect(result).toEqual({ ok: true });
		expect(attempts).toBe(2);
		expect(Date.now() - startedAt).toBeLessThan(100);
	});

	test("handles a rejected retry-body cancellation", async () => {
		let attempts = 0;
		let cancelCalls = 0;
		globalThis.fetch = (async () => {
			attempts += 1;
			if (attempts === 1) {
				return {
					ok: false,
					status: 429,
					statusText: "Too Many Requests",
					headers: new Headers({ "Retry-After": "0" }),
					body: {
						cancel: () => {
							cancelCalls += 1;
							return Promise.reject(new Error("cancel failed"));
						},
					},
				} as unknown as Response;
			}
			return Response.json({ ok: true });
		}) as unknown as typeof fetch;

		const result = await request(config, "/issues", {
			maxRetries: 1,
			schema: z.object({ ok: z.boolean() }),
		});
		await new Promise<void>((resolve) => setTimeout(resolve, 0));

		expect(result).toEqual({ ok: true });
		expect(cancelCalls).toBe(1);
	});

	test("aborts promptly when retry sleep sees a pre-aborted signal", async () => {
		const controller = new AbortController();
		globalThis.fetch = (async () =>
			({
				ok: false,
				status: 429,
				statusText: "Too Many Requests",
				headers: {
					get: () => {
						controller.abort();
						return "1";
					},
				},
				body: null,
			}) as unknown as Response) as unknown as typeof fetch;

		const startedAt = Date.now();
		const error = await requestError(() =>
			request(config, "/issues", {
				signal: controller.signal,
				maxRetryDelayMs: 1_000,
			}),
		);

		expect(error.code).toBe("ABORTED");
		expect(Date.now() - startedAt).toBeLessThan(100);
	});

	test.each([
		"POST",
		"PATCH",
		"DELETE",
	])("never retries %s even with Retry-After", async (method) => {
		let attempts = 0;
		globalThis.fetch = (async () => {
			attempts += 1;
			return new Response("no retry", {
				status: 429,
				headers: { "Retry-After": "0" },
			});
		}) as unknown as typeof fetch;

		const error = await requestError(() =>
			request(config, "/issues", {
				method,
				body: { summary: "mutation" },
			}),
		);

		expect(error.status).toBe(429);
		expect(attempts).toBe(1);
	});
});

async function requestError(
	action: () => Promise<unknown>,
): Promise<TrackerApiError> {
	try {
		await action();
	} catch (error) {
		if (error instanceof TrackerApiError) {
			return error;
		}
		throw error;
	}

	throw new Error("Expected request to fail");
}
