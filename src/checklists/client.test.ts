import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import {
	addChecklistItem,
	clearChecklist,
	createChecklistClient,
	deleteChecklistItem,
	editChecklistItem,
	listChecklistItems,
	TrackerChecklistClient,
} from "./index.ts";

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
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				undefined,
			],
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				undefined,
			],
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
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
		const overCapClient = {
			async request<T>(
				_path: string,
				options: { method?: string },
			): Promise<T> {
				if (options.method === "PATCH") bodies.push("patch");
				return Array.from({ length: 1001 }, (_, index) => ({
					id: String(index),
					text: "x",
					checked: false,
				})) as T;
			},
		};
		await expect(
			editChecklistItem("Q", "0", { checked: true }, { client: overCapClient }),
		).rejects.toThrow(/1000/);
		expect(bodies).toEqual([]);
		const missingClient = {
			async request<T>(
				_path: string,
				options: { method?: string },
			): Promise<T> {
				if (options.method === "PATCH") bodies.push("patch");
				return [{ id: "a", text: "A", checked: false }] as T;
			},
		};
		await expect(
			editChecklistItem(
				"Q",
				"missing",
				{ checked: true },
				{ client: missingClient },
			),
		).rejects.toThrow(/not found/);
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

	test("runs every operation against exact no-query v3 HTTP and auth", async () => {
		const calls: Array<{
			url: string;
			method: string;
			auth: string | null;
			body?: string;
		}> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				url: request.url,
				method: request.method,
				auth: request.headers.get("authorization"),
				body: init?.body === undefined ? undefined : String(init.body),
			});
			if (request.method === "GET")
				return Response.json([
					{ id: "a", text: "A", checked: false, unknown: { ok: true } },
				]);
			return Response.json({ id: 1, key: "Q-1", extra: { preserved: true } });
		}) as typeof fetch;
		await listChecklistItems("Q/1", { config });
		await addChecklistItem("Q/1", { text: "A" }, { config });
		await editChecklistItem("Q/1", "a", { checked: true }, { config });
		await deleteChecklistItem("Q/1", "a", { config });
		await clearChecklist("Q/1", { config });
		expect(calls.map(({ method, url, auth }) => [method, url, auth])).toEqual([
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				"OAuth secret-token",
			],
			[
				"POST",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				"OAuth secret-token",
			],
			[
				"GET",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				"OAuth secret-token",
			],
			[
				"PATCH",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems/a",
				"OAuth secret-token",
			],
			[
				"DELETE",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems/a",
				"OAuth secret-token",
			],
			[
				"DELETE",
				"https://tracker.example/v3/issues/Q%2F1/checklistItems",
				"OAuth secret-token",
			],
		]);
		expect(calls[1]?.body).toBe('{"text":"A"}');
		expect(calls[3]?.body).toBe(
			'[{"id":"a","text":"A","checked":true,"unknown":{"ok":true}}]',
		);
	});

	test("honors direct retry controls and ignores inherited config/controls/limit", async () => {
		const old = Object.prototype as Record<string, unknown>;
		const saved = {
			config: old.config,
			controls: old.controls,
			limit: old.limit,
		};
		old.config = { token: "polluted" };
		old.controls = { maxRetries: 2 };
		old.limit = 1;
		try {
			let seen: Record<string, unknown> = {};
			const client = {
				async request<T>(_path: string, options: Record<string, unknown>) {
					seen = options;
					return [{ id: "a", text: "A", checked: false }] as T;
				},
			};
			await listChecklistItems("Q", {
				client,
				limit: 2,
				maxRetries: 0,
				controls: { maxRetries: 2 },
				request: { maxRetries: 2 },
			});
			expect(seen.maxRetries).toBe(0);
		} finally {
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete old[key];
				else old[key] = value;
			}
		}
	});

	test("rejects unsafe header tuples before reading polluted or accessor slots", async () => {
		const old = Array.prototype as unknown as Record<string, unknown>;
		const saved0 = old[0];
		const saved1 = old[1];
		let requests = 0;
		const client = {
			async request<T>() {
				requests += 1;
				return [] as T;
			},
		};
		old[0] = "polluted";
		old[1] = "polluted";
		try {
			const sparse = [new Array(2)] as never;
			await expect(
				listChecklistItems("Q", { client, headers: sparse }),
			).rejects.toThrow();
			let getters = 0;
			const pair = new Array(2);
			Object.defineProperty(pair, "0", {
				get: () => {
					getters += 1;
					return "x";
				},
			});
			pair[1] = "y";
			await expect(
				listChecklistItems("Q", { client, headers: [pair] as never }),
			).rejects.toThrow();
			expect(getters).toBe(0);
			const valid = [["x-test", "ok"]] as [string, string][];
			await listChecklistItems("Q", { client, headers: valid });
			expect(requests).toBe(1);
		} finally {
			if (saved0 === undefined) delete old[0];
			else old[0] = saved0;
			if (saved1 === undefined) delete old[1];
			else old[1] = saved1;
		}
	});

	test("honors pre-aborted and mid-flight AbortSignals", async () => {
		let calls = 0;
		const controller = new AbortController();
		controller.abort();
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json([]);
		}) as unknown as typeof fetch;
		await expect(
			listChecklistItems("Q", { config, signal: controller.signal }),
		).rejects.toMatchObject({ code: "ABORTED" });
		expect(calls).toBe(0);
		const mid = new AbortController();
		globalThis.fetch = ((_input: string | URL | Request, init: RequestInit) => {
			calls += 1;
			return new Promise<Response>((_resolve, reject) =>
				init?.signal?.addEventListener("abort", () =>
					reject(new Error("aborted")),
				),
			);
		}) as unknown as typeof fetch;
		const pending = listChecklistItems("Q", { config, signal: mid.signal });
		mid.abort();
		await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
		expect(calls).toBe(1);
	});

	test("retries GET 429 by default but honors a direct zero", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return calls === 1
				? new Response("busy", { status: 429, headers: { "Retry-After": "0" } })
				: Response.json([]);
		}) as unknown as typeof fetch;
		await expect(
			listChecklistItems("Q", { config, maxRetries: 0 }),
		).rejects.toMatchObject({ code: "HTTP_ERROR" });
		expect(calls).toBe(1);
		await expect(listChecklistItems("Q", { config })).resolves.toEqual([]);
		expect(calls).toBe(2);
	});

	test("validates complete TrackerConfig shapes in constructors", () => {
		expect(
			createChecklistClient({
				...config,
				queue: "Q",
				boardId: 4,
				statusMap: { review: "Ready" },
			}),
		).toBeInstanceOf(TrackerChecklistClient);
		for (const bad of [
			{ ...config, boardId: "4" },
			{ ...config, statusMap: "{}" },
			{ ...config, boardId: 0 },
			{ ...config, orgId: undefined },
			{ ...config, orgId: undefined, cloudOrgId: undefined },
			{ ...config, baseUrl: "https://user:pass@example.test" },
		])
			expect(() => createChecklistClient(bad as never)).toThrow(/invalid/);
	});

	test("does not retry mutations and maps malformed responses safely", async () => {
		for (const status of [429, 500]) {
			for (const operation of ["add", "delete", "clear"] as const) {
				let calls = 0;
				globalThis.fetch = (async () => {
					calls += 1;
					return new Response("token-body", {
						status,
						headers: { "Retry-After": "0" },
					});
				}) as unknown as typeof fetch;
				const run =
					operation === "add"
						? addChecklistItem("Q", { text: "x" }, { config })
						: operation === "delete"
							? deleteChecklistItem("Q", "a", { config })
							: clearChecklist("Q", { config });
				await expect(run).rejects.toMatchObject({ code: "HTTP_ERROR" });
				expect(calls).toBe(1);
			}
			let editCalls = 0;
			globalThis.fetch = (async (_input, init) => {
				editCalls += 1;
				return init?.method === "GET"
					? Response.json([{ id: "a", text: "A", checked: false }])
					: new Response("body", { status, headers: { "Retry-After": "0" } });
			}) as typeof fetch;
			await expect(
				editChecklistItem("Q", "a", { checked: true }, { config }),
			).rejects.toMatchObject({ code: "HTTP_ERROR" });
			expect(editCalls).toBe(2);
		}
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json({ nope: true });
		}) as unknown as typeof fetch;
		await expect(
			addChecklistItem("Q", { text: "x" }, { config }),
		).rejects.toMatchObject({ code: "API_ERROR" });
		expect(calls).toBe(1);
	});
});
