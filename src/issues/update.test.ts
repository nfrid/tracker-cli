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

	test("requires typed tags to be nonempty while generic tags may clear", () => {
		expect(() => buildUpdateRequest("BTB-1", { tags: [] })).toThrow(CliError);
		expect(buildUpdateRequest("BTB-1", { fields: ["tags:=[]"] }).body).toEqual({
			tags: [],
		});
		expect(buildUpdateRequest("BTB-1", { tags: ["tag"] }).body).toEqual({
			tags: ["tag"],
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

	test("rejects inherited mutation fields while preserving null-prototype inputs", () => {
		const inherited = Object.create({ unset: ["assignee"], clearTags: true });
		expect(() => buildUpdateRequest("BTB-1", inherited)).toThrow(CliError);

		const safe = Object.create(null) as Record<string, unknown>;
		safe.summary = "S";
		expect(buildUpdateRequest("BTB-1", safe as never).body).toEqual({
			summary: "S",
		});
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
		for (const status of [429, 500]) {
			let calls = 0;
			globalThis.fetch = (async () => {
				calls += 1;
				if (calls === 1) {
					return new Response("try again", {
						status,
						headers: { "Retry-After": "0" },
					});
				}
				return Response.json({ key: "should-not-be-used" });
			}) as unknown as typeof fetch;
			await expect(
				updateIssue("BTB-1", { description: "" }, { config, maxRetries: 5 }),
			).rejects.toMatchObject({ status });
			expect(calls).toBe(1);
		}
	});

	test("maps timeout and abort controls without retrying", async () => {
		globalThis.fetch = (() =>
			new Promise<Response>(() => {})) as unknown as typeof fetch;
		await expect(
			updateIssue("BTB-1", { summary: "S" }, { config, timeoutMs: 5 }),
		).rejects.toMatchObject({ code: "TIMEOUT" });

		const controller = new AbortController();
		const pending = updateIssue(
			"BTB-1",
			{ summary: "S" },
			{
				config,
				signal: controller.signal,
			},
		);
		controller.abort();
		await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
	});

	test("rejects inherited options and invalid headers without calling a client", async () => {
		let calls = 0;
		class Client {
			async updateIssue() {
				calls += 1;
				return { key: "BTB-1" };
			}
		}
		const client = new Client();
		const inheritedOptions = Object.create({
			client,
			config,
			request: { maxRetries: 5 },
			controls: { timeoutMs: 1 },
			maxRetries: 5,
		});
		await expect(
			updateIssue("BTB-1", { summary: "S" }, inheritedOptions),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

		const ownNested = {
			client,
			request: Object.create({ maxRetries: 5 }),
		};
		await expect(
			updateIssue("BTB-1", { summary: "S" }, ownNested as never),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

		for (const headers of [
			{ Accept: 1 },
			{ Accept: null },
			{ Accept: {} },
			{ "Bad\nName": "value" },
			{ Accept: "value\r" },
			[["Accept", 1]],
			[["Accept"]],
			[["Accept", "json", "extra"]],
			[["Bad\nName", "value"]],
			[["Accept", "value\r"]],
		]) {
			await expect(
				updateIssue(
					"BTB-1",
					{ summary: "S" },
					{
						client,
						headers: headers as never,
					},
				),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		}
		for (const headers of [
			{ Accept: "json" },
			[["Accept", "json"]],
			new Headers({ Accept: "json" }),
		]) {
			await expect(
				updateIssue(
					"BTB-1",
					{ summary: "S" },
					{
						client,
						headers: headers as never,
					},
				),
			).resolves.toEqual({ key: "BTB-1" });
		}
		expect(calls).toBe(3);
	});

	test("rejects malformed configs before making a request", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			return Response.json({ key: "should-not-be-used" });
		}) as unknown as typeof fetch;
		for (const malformed of [
			{ ...config, token: " " },
			{ ...config, baseUrl: "not a URL" },
			{ ...config, authType: "basic" },
			{ ...config, orgId: undefined },
		]) {
			await expect(
				updateIssue("BTB-1", { summary: "S" }, { config: malformed as never }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		}
		expect(calls).toBe(0);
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
