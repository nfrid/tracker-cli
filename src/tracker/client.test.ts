import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { TrackerClient } from "./client.ts";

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
				return Response.json([{ id: "start" }]);
			}
			return Response.json([{ id: "fixed" }]);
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
			{ id: "start" },
		]);
		await expect(tracker.getResolutions("BTB-1", "close")).resolves.toEqual([
			{ id: "fixed" },
		]);

		expect(
			requests.map((request) => `${request.method} ${request.url}`),
		).toEqual([
			"POST https://tracker.example/v2/issues/_search",
			"POST https://tracker.example/v2/issues/_count",
			"POST https://tracker.example/v2/issues",
			"PATCH https://tracker.example/v2/issues/BTB-1",
			"GET https://tracker.example/v2/issues/BTB-1/transitions",
			"GET https://tracker.example/v2/issues/BTB-1/transitions/close/resolutions",
		]);
		expect(await requests[0]?.json()).toEqual({ query: "Queue: BTB" });
		expect(requests[0]?.headers.get("x-cloud-org-id")).toBe("cloud-org-1");
	});
});
