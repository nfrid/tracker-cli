import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	buildSearchRequest,
	countIssues,
	parseSearchSort,
	type SearchClient,
	searchIssues,
} from "./search.ts";

const originalFetch = globalThis.fetch;
const searchEnvKeys = [
	"YANDEX_TRACKER_BASE_URL",
	"YANDEX_TRACKER_TOKEN",
	"YANDEX_TRACKER_ORG_ID",
	"YANDEX_TRACKER_QUEUE",
] as const;
const originalSearchEnv = Object.fromEntries(
	searchEnvKeys.map((key) => [key, Bun.env[key]]),
);

const config: TrackerConfig = {
	authType: "oauth",
	baseUrl: "https://tracker.example/v2",
	orgId: "org-1",
	token: "token",
	queue: "CFG",
};

afterEach(() => {
	globalThis.fetch = originalFetch;
	for (const key of searchEnvKeys) {
		const value = originalSearchEnv[key];
		if (value === undefined) delete Bun.env[key];
		else Bun.env[key] = value;
	}
});

describe("search request builder", () => {
	test("builds deterministic structured TQL and URL parameters", () => {
		const escapedAssignee = 'Ada\\"Lovelace'
			.replaceAll("\\", "\\\\")
			.replaceAll('"', '\\"');
		expect(
			buildSearchRequest({
				queue: " BTB ",
				assignee: 'Ada\\"Lovelace',
				status: "open",
				sprint: "Sprint 1",
				sort: parseSearchSort("summary:desc,key.asc:ASC"),
				fields: ["key", "summary"],
				limit: 75,
			}),
		).toEqual({
			method: "POST",
			path: "/issues/_search",
			body: {
				query: `Queue: "BTB" Assignee: "${escapedAssignee}" Status: "open" Sprint: "Sprint 1" Resolution: empty() "Sort By": summary DESC, key.asc ASC`,
			},
			query: { page: "1", perPage: "50", fields: "key,summary" },
		});
	});

	test("uses raw TQL unchanged and rejects injection inputs", () => {
		expect(
			buildSearchRequest({ query: " Queue: BTB OR Status: open " }).body.query,
		).toBe(" Queue: BTB OR Status: open ");
		expect(() => buildSearchRequest({ query: "   " })).toThrow(CliError);
		expect(() =>
			buildSearchRequest({ queue: "BTB", status: "x\nOR y" }),
		).toThrow(CliError);
		expect(() => buildSearchRequest({ queue: "\ud800" })).toThrow(CliError);
		expect(() => buildSearchRequest({ query: "x", queue: "BTB" })).toThrow(
			CliError,
		);
	});

	test("requires a queue for structured requests and supports closed/all", () => {
		expect(() => buildSearchRequest()).toThrow(
			/A Tracker queue is required for structured search/,
		);
		expect(
			buildSearchRequest({ queue: "BTB", closed: true, fields: "all" }).body
				.query,
		).toBe('Queue: "BTB" Resolution: notEmpty()');
		expect(
			buildSearchRequest({ queue: "BTB", fields: ["all"] }).query,
		).not.toHaveProperty("fields");
		expect(() =>
			buildSearchRequest({ queue: "BTB", fields: ["all", "key"] }),
		).toThrow(CliError);
		expect(() =>
			buildSearchRequest({ queue: "BTB", fields: ["key", " all "] }),
		).toThrow(CliError);
	});
});

describe("runtime search validation", () => {
	const invalidInputs: Array<[string, unknown]> = [
		["non-string query", { query: 42 }],
		["non-string queue", { queue: null }],
		["non-string assignee", { queue: "Q", assignee: {} }],
		["non-string status", { queue: "Q", status: [] }],
		["non-string sprint", { queue: "Q", sprint: true }],
		["non-boolean closed", { queue: "Q", closed: "true" }],
		["non-array sort", { queue: "Q", sort: {} }],
		["null sort item", { queue: "Q", sort: [null] }],
		[
			"null sort field",
			{ queue: "Q", sort: [{ field: null, direction: "asc" }] },
		],
		[
			"invalid sort direction",
			{ queue: "Q", sort: [{ field: "key", direction: null }] },
		],
		["non-array fields", { queue: "Q", fields: {} }],
		["non-string field", { queue: "Q", fields: [null] }],
		["non-number limit", { queue: "Q", limit: {} }],
	];

	for (const [name, input] of invalidInputs) {
		test(`rejects ${name} with INVALID_ARGUMENT`, () => {
			expect(() => buildSearchRequest(input as never)).toThrow(CliError);
		});
	}

	test("rejects builder-only pagination on high-level APIs", async () => {
		await expect(
			searchIssues({ queue: "Q", page: 1 } as never),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		await expect(
			countIssues({ queue: "Q", perPage: 50 } as never),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
	});
});

describe("search pagination", () => {
	test("reduces the final page and never makes an extra request", async () => {
		const requests: Array<{ page: string; perPage: string }> = [];
		const client: SearchClient = {
			async searchIssues(_body, controls) {
				const query = (controls?.query ?? {}) as Record<string, string>;
				requests.push({ page: query.page ?? "", perPage: query.perPage ?? "" });
				return Array.from({ length: Number(query.perPage) }, (_, index) => ({
					key: `BTB-${requests.length}-${index}`,
				}));
			},
			async countIssues() {
				return 0;
			},
		};
		const result = await searchIssues(
			{ queue: "BTB", limit: 55 },
			{ config, client },
		);
		expect(result).toHaveLength(55);
		expect(requests).toEqual([
			{ page: "1", perPage: "50" },
			{ page: "2", perPage: "5" },
		]);
	});

	test("places search and count selectors in the official API requests", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			requests.push(request);
			return request.url.includes("/_count")
				? Response.json({ count: 7 })
				: Response.json([{ key: "BTB-1" }], {
						headers: { "X-Total-Pages": "1" },
					});
		}) as typeof fetch;

		expect(
			await searchIssues(
				{ queue: "BTB", fields: ["key"], limit: 1 },
				{ config },
			),
		).toEqual([{ key: "BTB-1" }]);
		expect(await countIssues({ query: "Queue: BTB" }, { config })).toBe(7);
		expect(requests.map((request) => new URL(request.url).toString())).toEqual([
			"https://tracker.example/v2/issues/_search?page=1&perPage=1&fields=key",
			"https://tracker.example/v2/issues/_count",
		]);
		expect(await requests[0]?.json()).toEqual({
			query: 'Queue: "BTB" Resolution: empty()',
		});
		expect(await requests[1]?.json()).toEqual({ query: "Queue: BTB" });
	});

	test("retains a first-page total-pages bound when later headers are absent", async () => {
		let calls = 0;
		const client: SearchClient = {
			async searchIssues(_body, controls) {
				calls += 1;
				controls?.onResponse?.(
					new Response(null, {
						headers:
							calls === 1
								? { "X-Total-Pages": "2" }
								: { "X-Total-Pages": "99" },
					}),
				);
				return Array.from({ length: 50 }, (_, index) => ({
					key: `BTB-${index}`,
				}));
			},
			async countIssues() {
				return 0;
			},
		};
		expect(
			await searchIssues({ queue: "BTB", limit: 150 }, { config, client }),
		).toHaveLength(100);
		expect(calls).toBe(2);
	});

	test("retains a first-page total-count bound when later headers are absent", async () => {
		let calls = 0;
		const client: SearchClient = {
			async searchIssues(_body, controls) {
				calls += 1;
				controls?.onResponse?.(
					new Response(null, {
						headers:
							calls === 1
								? { "X-Total-Count": "100" }
								: { "X-Total-Count": "999" },
					}),
				);
				return Array.from({ length: 50 }, (_, index) => ({
					key: `BTB-${index}`,
				}));
			},
			async countIssues() {
				return 0;
			},
		};
		expect(
			await searchIssues({ queue: "BTB", limit: 150 }, { config, client }),
		).toHaveLength(100);
		expect(calls).toBe(2);
	});

	test("tightens a pagination bound when a later header is smaller", async () => {
		let calls = 0;
		const client: SearchClient = {
			async searchIssues(_body, controls) {
				calls += 1;
				controls?.onResponse?.(
					new Response(null, {
						headers: { "X-Total-Pages": calls === 1 ? "3" : "2" },
					}),
				);
				return Array.from({ length: 50 }, (_, index) => ({
					key: `BTB-${index}`,
				}));
			},
			async countIssues() {
				return 0;
			},
		};
		expect(
			await searchIssues({ queue: "BTB", limit: 150 }, { config, client }),
		).toHaveLength(100);
		expect(calls).toBe(2);
	});

	test("stops on a short page and honors total pages", async () => {
		let calls = 0;
		const client: SearchClient = {
			async searchIssues(_body, controls) {
				calls += 1;
				controls?.onResponse?.(
					new Response(null, { headers: { "X-Total-Pages": "99" } }),
				);
				return [{ key: "BTB-1" }];
			},
			async countIssues() {
				return 0;
			},
		};
		expect(
			await searchIssues({ queue: "BTB", limit: 100 }, { config, client }),
		).toHaveLength(1);
		expect(calls).toBe(1);
	});

	test("counts once with the selector body only", async () => {
		let body: unknown;
		let calls = 0;
		const client: SearchClient = {
			async searchIssues() {
				return [];
			},
			async countIssues(value) {
				calls += 1;
				body = value;
				return 4;
			},
		};
		expect(await countIssues({ queue: "BTB" }, { config, client })).toBe(4);
		expect(calls).toBe(1);
		expect(body).toEqual({ query: 'Queue: "BTB" Resolution: empty()' });
	});
});
