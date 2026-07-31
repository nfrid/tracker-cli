import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	buildUpdateRequest,
	normalizeUpdateIssueKey,
	updateIssue,
} from "./update.ts";

const config: TrackerConfig = {
	baseUrl: "https://tracker.example/v2",
	token: "token",
	authType: "oauth",
	orgId: "org",
};

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("update request builder", () => {
	test("builds all typed shapes and typed values override generic values", () => {
		expect(
			buildUpdateRequest(" BTB/1 ", {
				fields: [
					"summary=generic",
					"description=generic",
					"queue=generic",
					"type=generic",
					"priority=generic",
					"assignee=generic",
					"parent=generic",
					'sprint:="generic"',
					'tags:=["generic"]',
					"custom=",
				],
				summary: " summary ",
				description: "exact\n",
				queue: " queue ",
				type: " Type ",
				priority: " Priority ",
				assignee: " ada ",
				parent: " BTB-2 ",
				sprint: " S1 ",
				tags: [" one "],
			}),
		).toEqual({
			method: "PATCH",
			path: "/issues/BTB%2F1",
			body: {
				summary: " summary ",
				description: "exact\n",
				queue: "queue",
				type: "Type",
				priority: "Priority",
				assignee: "ada",
				parent: "BTB-2",
				sprint: ["S1"],
				tags: ["one"],
				custom: "",
			},
		});
	});

	test("supports each clear and combined clear", () => {
		expect(buildUpdateRequest("BTB-1", { unset: ["assignee"] }).body).toEqual({
			assignee: null,
		});
		expect(buildUpdateRequest("BTB-1", { unset: ["sprint"] }).body).toEqual({
			sprint: null,
		});
		expect(buildUpdateRequest("BTB-1", { clearTags: true }).body).toEqual({
			tags: [],
		});
		expect(
			buildUpdateRequest("BTB-1", {
				unset: ["assignee", "sprint"],
				clearTags: true,
			}).body,
		).toEqual({ assignee: null, sprint: null, tags: [] });
	});

	test("rejects collisions, duplicates, unsupported clears, and empty updates", () => {
		const cases = [
			{ fields: ["assignee:=null"], assignee: "ada" },
			{ fields: ["sprint:=null"], sprint: "S1" },
			{ fields: ["tags:=null"], tags: ["tag"] },
			{ fields: ["tags:=[]"], tags: ["tag"] },
			{ fields: ["assignee=ada"], unset: ["assignee"] as const },
			{ fields: ["assignee=ada"], unset: ["assignee"] as const },
			{ fields: ["tags:=[]"], clearTags: true },
			{ tags: ["tag"], clearTags: true },
			{ unset: ["assignee", "assignee"] as const },
			{ unset: ["tags"] as never },
			{},
		] as const;
		for (const input of cases) {
			expect(() => buildUpdateRequest("BTB-1", input)).toThrow(CliError);
		}
	});

	test("validates keys and preserves the input object", () => {
		const input = { summary: "S", fields: ["x=1"] };
		const snapshot = structuredClone(input);
		expect(normalizeUpdateIssueKey("  BTB/1  ")).toBe("BTB/1");
		for (const key of ["", " \t", "BTB\u00001", "BTB\ud8001"]) {
			expect(() => buildUpdateRequest(key, input)).toThrow(CliError);
		}
		expect(buildUpdateRequest("BTB-1", input).body).toEqual({
			x: "1",
			summary: "S",
		});
		expect(input).toEqual(snapshot);
	});
});

describe("update issue", () => {
	test("uses a seam and sends the normalized key, body, and controls", async () => {
		let received: unknown[] = [];
		const client = {
			updateIssue: async (...args: unknown[]) => {
				received = args;
				return { key: "BTB-1" };
			},
		};
		await expect(
			updateIssue(
				" BTB-1 ",
				{ summary: "S" },
				{
					client,
					request: { timeoutMs: 10 },
				},
			),
		).resolves.toEqual({ key: "BTB-1" });
		expect(received[0]).toBe("BTB-1");
		expect(received[1]).toEqual({ summary: "S" });
		expect(received[2]).toEqual({ timeoutMs: 10 });
	});

	test("sends one PATCH and never retries it", async () => {
		let calls = 0;
		let request: Request | undefined;
		globalThis.fetch = (async (input, init) => {
			calls += 1;
			request = new Request(String(input), init);
			return Response.json({ key: "BTB-1" });
		}) as typeof fetch;
		await expect(
			updateIssue("BTB-1", { description: "" }, { config, maxRetries: 5 }),
		).resolves.toEqual({ key: "BTB-1" });
		expect(calls).toBe(1);
		expect(request?.method).toBe("PATCH");
		expect(await request?.json()).toEqual({ description: "" });
	});

	test("turns malformed runtime values into CliError", async () => {
		for (const input of [null, [], 42, "input", Symbol("input")]) {
			await expect(
				updateIssue("BTB-1", input as never, { client: {} as never }),
			).rejects.toMatchObject({
				code: "INVALID_ARGUMENT",
			});
		}
	});
});
