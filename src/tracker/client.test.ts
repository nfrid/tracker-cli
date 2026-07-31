import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { TrackerApiError, TrackerClient } from "./client.ts";

const config: TrackerConfig = {
	authType: "iam",
	baseUrl: "https://tracker.example/v2",
	cloudOrgId: "cloud-org-1",
	orgId: undefined,
	token: "secret-token",
};

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("TrackerClient typed endpoints", () => {
	test("uses typed search, count, mutation, transition, and resolution endpoints", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			const request = new Request(String(input), init);
			requests.push(request);
			const url = new URL(request.url);

			if (url.pathname.endsWith("/_search")) {
				return Response.json([{ key: "BTB-1" }]);
			}
			if (url.pathname.endsWith("/_count")) {
				return Response.json({ count: 4 });
			}
			if (request.method === "POST") {
				return Response.json({ key: "BTB-2" });
			}
			if (request.method === "PATCH") {
				return Response.json({ key: "BTB-1", summary: "updated" });
			}
			if (url.pathname.endsWith("/transitions")) {
				return Response.json([
					{ id: "start", to: { id: "ready", key: "ready", display: "Ready" } },
				]);
			}
			return Response.json([{ id: 42, key: "fixed", name: "Fixed" }]);
		}) as unknown as typeof fetch;

		const tracker = new TrackerClient(config);
		await expect(
			tracker.searchIssues({ query: "Queue: BTB" }),
		).resolves.toEqual([{ key: "BTB-1" }]);
		await expect(tracker.countIssues({ query: "Queue: BTB" })).resolves.toBe(4);
		await expect(tracker.createIssue({ summary: "new" })).resolves.toEqual({
			key: "BTB-2",
		});
		await expect(
			tracker.updateIssue("BTB-1", { summary: "updated" }),
		).resolves.toEqual({ key: "BTB-1", summary: "updated" });
		await expect(tracker.getTransitions("BTB-1")).resolves.toEqual([
			{ id: "start", to: { id: "ready", key: "ready", display: "Ready" } },
		]);
		await expect(
			tracker.executeTransition("BTB-1", "close", { resolution: "fixed" }),
		).resolves.toEqual({ key: "BTB-2" });
		await expect(tracker.getResolutions()).resolves.toEqual([
			{ id: 42, key: "fixed", name: "Fixed" },
		]);

		expect(
			requests.map((request) => `${request.method} ${request.url}`),
		).toEqual([
			"POST https://tracker.example/v2/issues/_search",
			"POST https://tracker.example/v2/issues/_count",
			"POST https://tracker.example/v2/issues",
			"PATCH https://tracker.example/v2/issues/BTB-1",
			"GET https://tracker.example/v2/issues/BTB-1/transitions",
			"POST https://tracker.example/v2/issues/BTB-1/transitions/close/_execute",
			"GET https://tracker.example/v2/resolutions",
		]);
		expect(await requests[0]?.json()).toEqual({ query: "Queue: BTB" });
		expect(requests[0]?.headers.get("x-cloud-org-id")).toBe("cloud-org-1");
	});

	test("scopes default credentials for absolute getRaw URLs", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			requests.push(new Request(String(input), init));
			return new Response(null, { status: 204 });
		}) as unknown as typeof fetch;
		const tracker = new TrackerClient(config);

		await tracker.getRaw("https://tracker.example/v2/file");
		await tracker.getRaw("https://cdn.example/file");
		await tracker.getRaw(
			"https://cdn.example/file",
			{},
			{
				Authorization: "Explicit external credential",
				"X-Cloud-Org-ID": "explicit-org",
			},
		);

		expect(requests[0]?.headers.get("authorization")).toBe(
			"Bearer secret-token",
		);
		expect(requests[0]?.headers.get("x-cloud-org-id")).toBe("cloud-org-1");
		expect(requests[1]?.headers.get("authorization")).toBeNull();
		expect(requests[1]?.headers.get("x-cloud-org-id")).toBeNull();
		expect(requests[2]?.headers.get("authorization")).toBe(
			"Explicit external credential",
		);
		expect(requests[2]?.headers.get("x-cloud-org-id")).toBe("explicit-org");
	});

	test("opts search and count into bounded Retry-After retries", async () => {
		const attempts = new Map<string, number>();
		globalThis.fetch = (async (
			input: string | URL | Request,
			_init: RequestInit | undefined,
		) => {
			const path = new URL(String(input)).pathname;
			const attempt = (attempts.get(path) ?? 0) + 1;
			attempts.set(path, attempt);

			if (attempt === 1) {
				return new Response("try again", {
					status: 429,
					headers: { "Retry-After": "0" },
				});
			}

			return path.endsWith("/_count")
				? Response.json({ count: 2 })
				: Response.json([{ key: "BTB-1" }]);
		}) as unknown as typeof fetch;

		const tracker = new TrackerClient(config);
		await expect(tracker.searchIssues()).resolves.toEqual([{ key: "BTB-1" }]);
		await expect(tracker.countIssues()).resolves.toBe(2);

		expect(attempts.get("/v2/issues/_search")).toBe(2);
		expect(attempts.get("/v2/issues/_count")).toBe(2);
	});

	test("does not retry create, update, or transition execution", async () => {
		const attempts: string[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			attempts.push(new Request(String(input), init).method);
			return new Response("no retry", {
				status: 429,
				headers: { "Retry-After": "0" },
			});
		}) as unknown as typeof fetch;
		const tracker = new TrackerClient(config);

		for (const operation of [
			() => tracker.createIssue({ summary: "new" }),
			() => tracker.updateIssue("BTB-1", { summary: "updated" }),
			() => tracker.executeTransition("BTB-1", "close"),
		]) {
			await expect(operation()).rejects.toBeInstanceOf(TrackerApiError);
		}

		expect(attempts).toEqual(["POST", "PATCH", "POST"]);
	});

	test("accepts official transition-array execution and rejects malformed execution data", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			if (calls === 1) {
				return Response.json([{ id: "close", to: { id: 4, key: "closed" } }]);
			}
			return Response.json("not-a-valid-execution");
		}) as unknown as typeof fetch;
		const tracker = new TrackerClient(config);
		await expect(tracker.executeTransition("BTB-1", "close")).resolves.toEqual([
			{ id: "close", to: { id: 4, key: "closed" } },
		]);
		await expect(
			tracker.executeTransition("BTB-1", "close"),
		).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
		});
	});

	test("requires bodies for ordinary endpoints but accepts empty execution success", async () => {
		globalThis.fetch = (async () =>
			new Response(null, { status: 204 })) as unknown as typeof fetch;
		const tracker = new TrackerClient(config);

		await expect(tracker.createIssue({ summary: "new" })).rejects.toMatchObject(
			{
				code: "INVALID_RESPONSE",
				status: 204,
			},
		);
		await expect(
			tracker.executeTransition("BTB-1", "close"),
		).resolves.toBeUndefined();
	});

	test("keeps timeout active while paginated JSON is read", async () => {
		globalThis.fetch = (() =>
			Promise.resolve(hangingResponse())) as unknown as typeof fetch;
		const tracker = new TrackerClient(config);

		await expect(
			tracker.getIssueComments("BTB-1", { timeoutMs: 5 }),
		).rejects.toMatchObject({ code: "TIMEOUT" });
	});

	test("honors external abort while paginated JSON is read", async () => {
		globalThis.fetch = (() =>
			Promise.resolve(hangingResponse())) as unknown as typeof fetch;
		const controller = new AbortController();
		const tracker = new TrackerClient(config);
		const pending = tracker.getIssueComments("BTB-1", {
			signal: controller.signal,
		});

		controller.abort();

		await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
	});
});

function hangingResponse(): Response {
	return {
		ok: true,
		status: 200,
		statusText: "OK",
		headers: new Headers(),
		text: () => new Promise<string>(() => {}),
	} as unknown as Response;
}
