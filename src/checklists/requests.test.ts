import { describe, expect, test } from "bun:test";
import {
	buildAddChecklistItemRequest,
	buildClearChecklistRequest,
	buildDeleteChecklistItemRequest,
	buildEditChecklistItemRequest,
	buildEditChecklistPlan,
	buildListChecklistItemsRequest,
	normalizeChecklistDate,
} from "./index.ts";

describe("checklist request builders", () => {
	test("builds exact official v3 paths, body, and bounds", () => {
		expect(buildListChecklistItemsRequest("Q/1")).toEqual({
			method: "GET",
			path: "/issues/Q%2F1/checklistItems",
			query: { perPage: 100 },
		});
		expect(
			buildListChecklistItemsRequest("Q-1", { limit: 1000 }).query,
		).toEqual({ perPage: 1000 });
		expect(
			buildAddChecklistItemRequest("Q-1", {
				text: "a\tb\nc\r",
				checked: false,
				assignee: "alice",
				deadline: { date: "2026-02-28T12:00:00+03:00", deadlineType: "date" },
			}),
		).toEqual({
			method: "POST",
			path: "/issues/Q-1/checklistItems",
			body: {
				text: "a\tb\nc\r",
				checked: false,
				assignee: "alice",
				deadline: { date: "2026-02-28T12:00:00+03:00", deadlineType: "date" },
			},
		});
		expect(buildDeleteChecklistItemRequest("Q-1", "a/b")).toEqual({
			method: "DELETE",
			path: "/issues/Q-1/checklistItems/a%2Fb",
		});
		expect(buildClearChecklistRequest("Q-1")).toEqual({
			method: "DELETE",
			path: "/issues/Q-1/checklistItems",
		});
	});

	test("edits an immutable complete snapshot and preserves nested unknown fields/order", () => {
		const snapshot = [
			{
				id: "a",
				text: "A",
				checked: false,
				nested: { list: [1, { keep: true }] },
			},
			{ id: "b", text: "B", checked: false, extra: "preserve" },
		];
		const body = buildEditChecklistItemRequest("Q", "b", snapshot as never, {
			checked: true,
		}).body;
		expect(body as unknown).toEqual([
			snapshot[0],
			{ id: "b", text: "B", checked: true, extra: "preserve" },
		]);
		expect(snapshot[1]?.checked).toBe(false);
		expect(
			buildEditChecklistPlan("Q", "b", { text: "new" }).patch.transform,
		).toMatchObject({
			targetId: "b",
			preserveUnknownFields: true,
			preserveOrder: true,
		});
	});

	test("rejects duplicates, cap overflow, unsafe data, and invalid deadlines", () => {
		const item = { id: "a", text: "A", checked: false };
		expect(() =>
			buildEditChecklistItemRequest("Q", "a", [item, item], { checked: true }),
		).toThrow(/unique/);
		expect(() =>
			buildEditChecklistItemRequest(
				"Q",
				"a",
				Array.from({ length: 1001 }, (_, i) => ({
					id: String(i),
					text: "x",
					checked: false,
				})),
				{ checked: true },
			),
		).toThrow(/1000/);
		const cycle: Record<string, unknown> = {};
		cycle.cycle = cycle;
		expect(() =>
			buildEditChecklistItemRequest("Q", "a", [{ ...item, cycle }] as never, {
				checked: true,
			}),
		).toThrow(/cycles/);
		const accessor = { ...item } as Record<string, unknown>;
		Object.defineProperty(accessor, "text", { get: () => "x" });
		expect(() =>
			buildEditChecklistItemRequest("Q", "a", [accessor as never], {
				checked: true,
			}),
		).toThrow();
		for (const date of [
			"2026-02-30T12:00Z",
			"2026-02-28T12:00",
			"2026-02-28T12:00+15:00",
		])
			expect(() => normalizeChecklistDate(date)).toThrow();
		expect(() =>
			buildAddChecklistItemRequest("Q", { text: "x\u0000" }),
		).toThrow();
		expect(() =>
			buildAddChecklistItemRequest("Q", {
				text: "x",
				deadline: { date: "2026-01-01T00:00Z", deadlineType: "date" },
			} as never),
		).not.toThrow();
	});
});
