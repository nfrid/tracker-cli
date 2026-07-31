import { describe, expect, test } from "bun:test";
import {
	paginateCursor,
	paginateLinks,
	parseLinkHeader,
	parseNextLink,
	TrackerPaginationError,
} from "./pagination.ts";

const linkOptions = {
	baseUrl: "https://tracker.example/proxy/v2",
	version: "v2" as const,
};

describe("Tracker pagination primitives", () => {
	test("parses next Link relations and constrains versioned paths", () => {
		expect(
			parseLinkHeader(
				'<https://tracker.example/proxy/v2/issues?cursor=abc>; rel="next", <https://tracker.example/proxy/v2/issues>; rel="last"',
			),
		).toBe("https://tracker.example/proxy/v2/issues?cursor=abc");
		expect(
			parseNextLink(
				'<https://tracker.example/proxy/v2/issues?cursor=abc>; rel="next"',
				linkOptions,
			)?.pathname,
		).toBe("/proxy/v2/issues");
		expect(() =>
			parseNextLink("https://other.example/issues", linkOptions),
		).toThrow(TrackerPaginationError);
		expect(() =>
			parseNextLink("https://tracker.example/proxy/v3/issues", linkOptions),
		).toThrow(TrackerPaginationError);
	});

	test("stops cursor pagination at the requested limit", async () => {
		const calls: Array<{ cursor?: string; limit: number }> = [];
		const items = await paginateCursor(
			async ({ cursor, limit, page }) => {
				calls.push({ cursor, limit });
				return {
					items: page === 0 ? ["a", "b"] : ["c"],
					nextCursor: "next",
				};
			},
			{ limit: 2, pageSize: 2 },
		);

		expect(items).toEqual(["a", "b"]);
		expect(calls).toEqual([{ limit: 2 }]);
	});

	test("rejects cursor cycles and applies the page safety cap", async () => {
		let calls = 0;
		await expect(
			paginateCursor(
				async () => {
					calls += 1;
					return { items: [calls], nextCursor: "same" };
				},
				{ pageSize: 1 },
			),
		).rejects.toThrow("cycle detected");

		calls = 0;
		const items = await paginateCursor(
			async () => {
				calls += 1;
				return { items: [calls], nextCursor: `cursor-${calls}` };
			},
			{ pageSize: 1, safetyCap: 2 },
		);
		expect(items).toEqual([1, 2]);
		expect(calls).toBe(2);
	});

	test("link paginator validates links before invoking the next callback", async () => {
		const calls: Array<URL | undefined> = [];
		const items = await paginateLinks(
			async ({ next }) => {
				calls.push(next);
				return next === undefined
					? {
							items: ["a"],
							next: "https://tracker.example/proxy/v2/issues?cursor=2",
						}
					: { items: ["b"] };
			},
			{ ...linkOptions, limit: 2, pageSize: 1 },
		);
		expect(items).toEqual(["a", "b"]);
		expect(calls.map((item) => item?.href)).toEqual([
			undefined,
			"https://tracker.example/proxy/v2/issues?cursor=2",
		]);

		await expect(
			paginateLinks(
				async () => ({
					items: ["a"],
					next: "https://other.example/issues",
				}),
				{ ...linkOptions, pageSize: 1 },
			),
		).rejects.toThrow(TrackerPaginationError);
	});
});
