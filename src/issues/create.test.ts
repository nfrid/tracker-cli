import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	buildCreateRequest,
	createIssue,
	parseGenericFields,
	readDescriptionFile,
} from "./create.ts";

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

describe("create request builder", () => {
	test("parses string, JSON, empty, and additional-equals generic values", () => {
		expect(parseGenericFields(["text=a=b", "empty=", "count:=2"])).toEqual({
			text: "a=b",
			empty: "",
			count: 2,
		});
	});

	test("rejects malformed, duplicate, invalid, and prototype keys", () => {
		for (const fields of [
			["text"],
			["text:=bad"],
			["text=one", "text=two"],
			["bad key=value"],
			["__proto__=bad"],
			["constructor=value"],
			["prototype=value"],
		]) {
			expect(() => parseGenericFields(fields)).toThrow(CliError);
		}
	});

	test("applies typed precedence and exact typed shapes", () => {
		expect(
			buildCreateRequest({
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
				],
				summary: " summary ",
				description: "exact\ncontent",
				queue: " queue ",
				type: " Bug ",
				priority: " High ",
				assignee: " ada ",
				parent: " BTB-1 ",
				sprint: " S1 ",
				tags: [" one ", "two"],
			}).body,
		).toEqual({
			summary: " summary ",
			description: "exact\ncontent",
			queue: "queue",
			type: "Bug",
			priority: "High",
			assignee: "ada",
			parent: "BTB-1",
			sprint: ["S1"],
			tags: ["one", "two"],
		});
	});

	test("rejects inherited and null input fields without pollution", () => {
		const inherited = Object.create({
			summary: "inherited",
			queue: "Q",
			fields: ["custom=inherited"],
		});
		expect(() => buildCreateRequest(inherited)).toThrow(CliError);
		expect(() =>
			buildCreateRequest({ summary: "S", queue: "Q", fields: null as never }),
		).toThrow(CliError);
		expect(() =>
			buildCreateRequest({
				summary: "S",
				queue: "Q",
				genericFields: null as never,
			}),
		).toThrow(CliError);

		const safe = Object.create(null) as Record<string, unknown>;
		safe.summary = "S";
		safe.queue = "Q";
		expect(buildCreateRequest(safe as never).body).toEqual({
			summary: "S",
			queue: "Q",
		});
	});

	test("requires valid summary and queue after merging", () => {
		expect(() => buildCreateRequest({ queue: "Q" })).toThrow("summary");
		expect(() => buildCreateRequest({ summary: "S" })).toThrow("queue");
		expect(() =>
			buildCreateRequest({ summary: "S", fields: ["queue:=1"] }),
		).toThrow(CliError);
		expect(() =>
			buildCreateRequest({ summary: 1 as never, queue: "Q" }),
		).toThrow(CliError);
	});

	test("uses a default queue only when generic queue is absent", () => {
		expect(
			buildCreateRequest({ summary: "S" }, { defaultQueue: " Q " }).body,
		).toEqual({ summary: "S", queue: "Q" });
		expect(
			buildCreateRequest(
				{ summary: "S", fields: ["queue=generic"] },
				{ defaultQueue: "env" },
			).body.queue,
		).toBe("generic");
	});
});

describe("create issue", () => {
	test("sends one exact POST without mutation retries", async () => {
		let calls = 0;
		let requestBody: unknown;
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			calls += 1;
			const request = new Request(String(input), init);
			requestBody = await request.json();
			return Response.json({ key: "BTB-1" });
		}) as unknown as typeof fetch;

		await expect(
			createIssue(
				{ summary: "S", queue: "Q" },
				{ config, request: { timeoutMs: 1000 } },
			),
		).resolves.toEqual({ key: "BTB-1" });
		expect(calls).toBe(1);
		expect(requestBody).toEqual({ summary: "S", queue: "Q" });
	});

	test("does not retry create after Retry-After responses", async () => {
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
				return Response.json({ key: "BTB-should-not-be-used" });
			}) as unknown as typeof fetch;

			await expect(
				createIssue({ summary: "S", queue: "Q" }, { config, maxRetries: 5 }),
			).rejects.toMatchObject({ status });
			expect(calls).toBe(1);
		}
	});

	test("rejects invalid header syntax and accepts valid headers", async () => {
		let calls = 0;
		class Client {
			async createIssue() {
				calls += 1;
				return { key: "BTB-1" };
			}
		}
		const client = new Client();
		const inheritedOptions = Object.create({ client, config, maxRetries: 5 });
		await expect(
			createIssue({ summary: "S", queue: "Q" }, inheritedOptions),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

		for (const input of [
			{ summary: "S", fields: null },
			{ summary: "S", genericFields: null },
		]) {
			await expect(
				createIssue(input as never, { client }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		}
		for (const headers of [
			{ Accept: 1 },
			{ Accept: null },
			{ Accept: {} },
			{ "Bad\nName": "value" },
			{ Accept: "value\r" },
			[["Accept", 1]],
			[["Accept"]],
			[["Bad\nName", "value"]],
			[["Accept", "value\r"]],
		]) {
			await expect(
				createIssue(
					{ summary: "S", queue: "Q" },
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
				createIssue(
					{ summary: "S", queue: "Q" },
					{ client, headers: headers as never },
				),
			).resolves.toEqual({ key: "BTB-1" });
		}
		expect(calls).toBe(3);
	});

	test("rejects invalid runtime input before config or client resolution", async () => {
		let clientCalls = 0;
		const client = {
			createIssue: async () => {
				clientCalls += 1;
				return { key: "BTB-should-not-be-used" };
			},
		};
		const invalidInputs: unknown[] = [null, [], 42, "input", Symbol("input")];

		for (const input of invalidInputs) {
			await expect(
				createIssue(input as never, { client }),
			).rejects.toBeInstanceOf(CliError);
			await expect(
				createIssue(input as never, { client }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		}

		expect(clientCalls).toBe(0);
	});
});

describe("description files", () => {
	test("preserves UTF-8 content and reports safe absolute read errors", () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-create-"),
		);
		const path = join(root, "description.md");
		writeFileSync(path, "  exact\n\ncontent  ", "utf8");
		try {
			expect(readDescriptionFile(path)).toBe("  exact\n\ncontent  ");
			expect(() => readDescriptionFile(join(root, "missing"))).toThrow(
				resolvePath(join(root, "missing")),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

function resolvePath(path: string): string {
	return new URL(`file://${path}`).pathname;
}
