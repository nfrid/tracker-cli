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
			parseLinkHeader(
				String.raw`<https://tracker.example/proxy/v2/issues?cursor=a,b>; title="a\",b"; rel="next"`,
			),
		).toBe("https://tracker.example/proxy/v2/issues?cursor=a,b");
		expect(
			parseLinkHeader(
				String.raw`<https://tracker.example/proxy/v2/issues?cursor=a,b>; title="a\\,b"; rel="next"`,
			),
		).toBe("https://tracker.example/proxy/v2/issues?cursor=a,b");
		for (const malformed of [
			'<https://tracker.example/proxy/v2/issues; rel="next"',
			'<https://tracker.example/proxy/v2/issues>; title="unclosed, rel=next',
			String.raw`<https://tracker.example/proxy/v2/issues>; title="dangling\\`,
		]) {
			expect(() => parseLinkHeader(malformed)).toThrow(TrackerPaginationError);
		}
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

	test("rejects unsafe encoded paths while preserving encoded query values", () => {
		for (const segment of [
			"%2f",
			"%2F",
			"%5c",
			"%5C",
			"%2e",
			"%2E%2e",
			".",
			"..",
			"%zz",
		]) {
			expect(() =>
				parseNextLink(
					`https://tracker.example/proxy/v2/issues/${segment}?cursor=%2f`,
					linkOptions,
				),
			).toThrow(TrackerPaginationError);
		}
		expect(() =>
			parseNextLink(
				"https://tracker.example/proxy/v2/%2e%2e/v3/issues",
				linkOptions,
			),
		).toThrow(TrackerPaginationError);
		expect(
			parseNextLink(
				"https://tracker.example/proxy/v2/issues?cursor=%2f",
				linkOptions,
			)?.search,
		).toBe("?cursor=%2f");
	});

	test("allows one safe opaque encoded slash but rejects recursive traversal", () => {
		const options = {
			...linkOptions,
			allowEncodedPathSeparators: true,
		};
		expect(
			parseNextLink(
				"https://tracker.example/proxy/v2/issues/ISSUE%2F1?cursor=2",
				options,
			)?.pathname,
		).toBe("/proxy/v2/issues/ISSUE%2F1");
		for (const attack of [
			"..%2F",
			"%2E%2E%2f",
			"%2E%2E%2f%5C",
			"%252F..%252F",
			"%25252F..%25252F",
		]) {
			expect(() =>
				parseNextLink(
					`https://tracker.example/proxy/v2/issues/${attack}`,
					options,
				),
			).toThrow(TrackerPaginationError);
		}
	});

	test("resolves relative links against the current response URL", () => {
		const currentUrl = "https://tracker.example/proxy/v2/issues?page=1";
		expect(
			parseNextLink("?cursor=2", { ...linkOptions, currentUrl })?.href,
		).toBe("https://tracker.example/proxy/v2/issues?cursor=2");
		expect(
			parseNextLink("page-2?cursor=2", { ...linkOptions, currentUrl })?.href,
		).toBe("https://tracker.example/proxy/v2/page-2?cursor=2");
		expect(parseNextLink("/proxy/v2/issues?cursor=2", linkOptions)?.href).toBe(
			"https://tracker.example/proxy/v2/issues?cursor=2",
		);
		expect(() => parseNextLink("?cursor=2", linkOptions)).toThrow(
			TrackerPaginationError,
		);
		for (const invalidCurrentUrl of [
			"https://other.example/proxy/v2/issues",
			"https://tracker.example/proxy/v3/issues",
			"https://tracker.example/proxy/v2/%2e%2e/v3/issues",
		]) {
			expect(() =>
				parseNextLink("?cursor=2", {
					...linkOptions,
					currentUrl: invalidCurrentUrl,
				}),
			).toThrow(TrackerPaginationError);
		}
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

	test("link paginator passes and validates current response URLs", async () => {
		const requests: Array<{
			next?: string;
			currentUrl?: string;
		}> = [];
		const items = await paginateLinks(
			async ({ next, currentUrl }) => {
				requests.push({ next: next?.href, currentUrl: currentUrl?.href });
				if (next === undefined) {
					return {
						items: ["a"],
						url: "https://tracker.example/proxy/v2/issues?page=1",
						next: "?cursor=2",
					};
				}
				return { items: ["b"], url: next };
			},
			{
				...linkOptions,
				currentUrl: "https://tracker.example/proxy/v2/issues?page=0",
				limit: 2,
				pageSize: 1,
			},
		);
		expect(items).toEqual(["a", "b"]);
		expect(requests).toEqual([
			{
				next: undefined,
				currentUrl: "https://tracker.example/proxy/v2/issues?page=0",
			},
			{
				next: "https://tracker.example/proxy/v2/issues?cursor=2",
				currentUrl: "https://tracker.example/proxy/v2/issues?cursor=2",
			},
		]);

		await expect(
			paginateLinks(
				async () => ({
					items: ["a"],
					url: "https://other.example/issues",
					next: "?cursor=2",
				}),
				{ ...linkOptions, pageSize: 1 },
			),
		).rejects.toThrow(TrackerPaginationError);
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
