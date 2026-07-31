import { describe, expect, test } from "bun:test";
import {
	buildAddIssueLinkRequest,
	buildDeleteIssueLinkRequest,
	buildListIssueLinksRequest,
	ISSUE_LINK_RELATIONSHIPS,
	normalizeIssueLinkLimit,
} from "./index.ts";

describe("issue link request builders", () => {
	test("exposes every official relationship and builds exact v3 requests", () => {
		expect(ISSUE_LINK_RELATIONSHIPS).toEqual([
			"relates",
			"is dependent by",
			"depends on",
			"is subtask for",
			"is parent task for",
			"duplicates",
			"is duplicated by",
			"is epic of",
			"has epic",
		]);
		expect(buildListIssueLinksRequest("Q/1")).toEqual({
			method: "GET",
			path: "/issues/Q%2F1/links",
		});
		expect(
			buildAddIssueLinkRequest("Q/1", {
				relationship: "depends on",
				issue: "Q/2/x",
			}),
		).toEqual({
			method: "POST",
			path: "/issues/Q%2F1/links",
			body: { relationship: "depends on", issue: "Q/2/x" },
		});
		expect(buildDeleteIssueLinkRequest("Q/1", "link/id")).toEqual({
			method: "DELETE",
			path: "/issues/Q%2F1/links/link%2Fid",
		});
	});

	test("accepts null-prototype data and rejects unknown, accessor, control, and surrogate values", () => {
		const input = Object.create(null) as Record<string, unknown>;
		input.relationship = "relates";
		input.issue = "Q-2";
		expect(buildAddIssueLinkRequest("Q-1", input as never).body).toEqual({
			relationship: "relates",
			issue: "Q-2",
		});
		for (const bad of [
			{ relationship: "nope", issue: "Q-2" },
			{ relationship: "relates", issue: "\u0000" },
			{ relationship: "relates", issue: "\ud800" },
			{ relationship: "relates", issue: "Q-2", extra: true },
		])
			expect(() => buildAddIssueLinkRequest("Q-1", bad as never)).toThrow();
		const accessor = {} as Record<string, unknown>;
		Object.defineProperty(accessor, "issue", { get: () => "Q-2" });
		expect(() =>
			buildAddIssueLinkRequest("Q-1", {
				relationship: "relates",
				...accessor,
			} as never),
		).toThrow();
	});

	test("rejects non-opaque IDs and enforces the collection cap", () => {
		for (const value of [null, {}, [], " ", ".", "..", "Q\n1", "\udc00"]) {
			expect(() => buildListIssueLinksRequest(value as never)).toThrow();
		}
		expect(normalizeIssueLinkLimit(100)).toBe(100);
		expect(normalizeIssueLinkLimit(1000)).toBe(1000);
		expect(() => normalizeIssueLinkLimit(0)).toThrow();
		expect(() => normalizeIssueLinkLimit(1001)).toThrow();
	});
});
