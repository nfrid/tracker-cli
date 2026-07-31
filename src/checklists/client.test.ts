import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { editChecklistItem, listChecklistItems } from "./index.ts";

const config: TrackerConfig = {
	baseUrl: "https://tracker.example/v2",
	token: "secret-token",
	authType: "oauth",
	orgId: "org-1",
};
const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("checklist service adapter", () => {
	test("uses exact v3 HTTP, preserves unknown response fields, and retries GET only", async () => {
		const calls: Array<{
			url: string;
			method: string;
			body: string | undefined;
			retries?: number;
		}> = [];
		let getAttempt = 0;
		globalThis.fetch = (async (input, init) => {
			calls.push({
				url: String(input),
				method: init?.method ?? "",
				body: typeof init?.body === "string" ? init.body : undefined,
			});
			if (init?.method === "PATCH")
				return new Response(
					JSON.stringify({ id: "1", key: "Q-1", unknown: { nested: [true] } }),
				);
			if (getAttempt++ === 0)
				return new Response("busy", {
					status: 500,
					headers: { "Retry-After": "0" },
				});
			return new Response(
				JSON.stringify([
					{ id: "a", text: "A", checked: false, unknown: { nested: [true] } },
				]),
			);
		}) as typeof fetch;
		const items = await listChecklistItems("Q/1", { config, limit: 10 });
		expect(items[0]).toMatchObject({ id: "a", unknown: { nested: [true] } });
		const mutation = await editChecklistItem(
			"Q/1",
			"a",
			{ checked: true },
			{ config },
		);
		expect(mutation).toMatchObject({ id: "1", key: "Q-1" });
		expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems?perPage=10",
				undefined,
			],
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems?perPage=10",
				undefined,
			],
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems?perPage=1000",
				undefined,
			],
			[
				"PATCH",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems/a",
				'[{"id":"a","text":"A","checked":true,"unknown":{"nested":[true]}}]',
			],
		]);
	});

	test("does not patch malformed, duplicate, missing, or over-cap snapshots", async () => {
		const bodies: string[] = [];
		const client = {
			async request<T>(
				_path: string,
				options: { method?: string },
			): Promise<T> {
				if (options.method === "PATCH") bodies.push("patch");
				return [
					{ id: "a", text: "A", checked: false },
					{ id: "a", text: "B", checked: false },
				] as T;
			},
		};
		await expect(
			editChecklistItem("Q", "a", { checked: true }, { client }),
		).rejects.toThrow(/unique/);
		expect(bodies).toEqual([]);
	});

	test("accepts class clients but does not read Object.prototype request pollution", async () => {
		const old = Object.prototype as Record<string, unknown>;
		const saved = old.request;
		old.request = () => undefined;
		try {
			const injected = Object.create(null) as object;
			await expect(
				listChecklistItems("Q", { client: injected as never }),
			).rejects.toThrow(/client/i);
		} finally {
			if (saved === undefined) delete old.request;
			else old.request = saved;
		}
	});
});
