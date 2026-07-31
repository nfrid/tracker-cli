import { describe, expect, test } from "bun:test";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import {
	parseLinksAddArgs,
	parseLinksDeleteArgs,
	parseLinksListArgs,
} from "./links.ts";
import type { CommandContext } from "./types.ts";

function context() {
	let stdout = "";
	let stderr = "";
	const streams: CommandContext = {
		stdout: {
			write: (value: string) => {
				stdout += value;
				return true;
			},
		},
		stderr: {
			write: (value: string) => {
				stderr += value;
				return true;
			},
		},
	};
	return { streams, read: () => ({ stdout, stderr }) };
}

describe("links CLI", () => {
	test("parses list/add/delete and rejects duplicate/semantic values", () => {
		expect(parseLinksListArgs(["Q-1", "--limit", "20"])).toMatchObject({
			issue: "Q-1",
			limit: 20,
		});
		expect(
			parseLinksAddArgs([
				"Q-1",
				"--relationship",
				"is epic of",
				"--linked-issue",
				"Q-2",
				"--dry-run",
			]).input,
		).toEqual({ relationship: "is epic of", issue: "Q-2" });
		expect(parseLinksDeleteArgs(["Q-1", "9", "--confirm"])).toMatchObject({
			issue: "Q-1",
			linkId: "9",
			confirm: true,
		});
		expect(() =>
			parseLinksAddArgs([
				"Q-1",
				"--relationship",
				"relates",
				"--relationship=relates",
				"--linked-issue",
				"Q-2",
			]),
		).toThrow();
		expect(() => parseLinksDeleteArgs(["Q-1", "9"])).toThrow(/confirm/);
	});

	test("all mutation dry-runs are exact and do not load env", async () => {
		for (const args of [
			[
				"--json",
				"links",
				"add",
				"Q/1",
				"--relationship",
				"relates",
				"--linked-issue",
				"Q/2",
				"--dry-run",
			],
			["links", "delete", "Q/1", "9", "--dry-run", "--json"],
		]) {
			let loads = 0;
			const result = context();
			const code = await main(
				args,
				async () => {
					loads += 1;
				},
				result.streams,
				runCli,
			);
			expect(code).toBe(0);
			expect(loads).toBe(0);
			expect(result.read().stderr).toBe("");
			expect(result.read().stdout).toContain('"ok": true');
		}
		const result = context();
		await main(
			[
				"links",
				"add",
				"Q/1",
				"--relationship",
				"depends on",
				"--linked-issue",
				"Q/2",
				"--dry-run",
				"--format",
				"pretty",
			],
			async () => {
				throw new Error("must not load");
			},
			result.streams,
			runCli,
		);
		expect(result.read().stdout).toContain("/issues/Q%2F1/links");
	});

	test("bare links help skips config and output positions remain supported", async () => {
		let loads = 0;
		const result = context();
		const code = await main(
			["--json", "links"],
			async () => {
				loads += 1;
			},
			result.streams,
			runCli,
		);
		expect(code).toBe(0);
		expect(loads).toBe(0);
		expect(result.read().stdout).toContain("List and manage v3 issue links");
	});

	test("runs list/add/delete live in every JSON output position with exact v3 requests", async () => {
		const originalFetch = globalThis.fetch;
		const requests: Array<{
			url: string;
			method: string;
			body?: string;
			auth: string | null;
		}> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			requests.push({
				url: request.url,
				method: request.method,
				body: init?.body === undefined ? undefined : String(init.body),
				auth: request.headers.get("authorization"),
			});
			if (request.method === "DELETE")
				return new Response(null, { status: 204 });
			if (request.method === "POST")
				return Response.json(
					{
						id: "1",
						type: { id: "relates" },
						direction: "outward",
						object: { id: "2", key: "Q-2" },
					},
					{ status: 201 },
				);
			return Response.json([
				{
					id: "1",
					type: { id: "relates" },
					direction: "outward",
					object: { id: "2", key: "Q-2" },
				},
			]);
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
			YANDEX_TRACKER_TOKEN: "ambient-secret",
			YANDEX_TRACKER_ORG_ID: "org",
		};
		const cases = [
			["--json", "links", "list", "Q/1"],
			["links", "--json", "list", "Q/1"],
			["links", "list", "Q/1", "--json"],
			[
				"--json",
				"links",
				"add",
				"Q/1",
				"--relationship",
				"relates",
				"--linked-issue",
				"Q/2",
			],
			[
				"links",
				"--json",
				"add",
				"Q/1",
				"--relationship",
				"relates",
				"--linked-issue",
				"Q/2",
			],
			[
				"links",
				"add",
				"Q/1",
				"--relationship",
				"relates",
				"--linked-issue",
				"Q/2",
				"--json",
			],
			["--json", "links", "delete", "Q/1", "1", "--confirm"],
			["links", "--json", "delete", "Q/1", "1", "--confirm"],
			["links", "delete", "Q/1", "1", "--confirm", "--json"],
		] as string[][];
		try {
			for (const [caseIndex, args] of cases.entries()) {
				const result = context();
				result.streams.config = { env };
				await runCli(args, result.streams);
				const output = JSON.parse(result.read().stdout);
				expect(output.ok).toBe(true);
				if (caseIndex >= 6) expect(output.data).toBeNull();
				expect(result.read().stderr).toBe("");
			}
			expect(requests).toHaveLength(9);
			expect(
				requests.slice(0, 3).map(({ method, url }) => `${method} ${url}`),
			).toEqual([
				"GET https://tracker.test/v3/issues/Q%2F1/links",
				"GET https://tracker.test/v3/issues/Q%2F1/links",
				"GET https://tracker.test/v3/issues/Q%2F1/links",
			]);
			expect(
				requests.slice(3, 6).map(({ method, url }) => `${method} ${url}`),
			).toEqual([
				"POST https://tracker.test/v3/issues/Q%2F1/links",
				"POST https://tracker.test/v3/issues/Q%2F1/links",
				"POST https://tracker.test/v3/issues/Q%2F1/links",
			]);
			expect(
				requests.slice(6).map(({ method, url }) => `${method} ${url}`),
			).toEqual([
				"DELETE https://tracker.test/v3/issues/Q%2F1/links/1",
				"DELETE https://tracker.test/v3/issues/Q%2F1/links/1",
				"DELETE https://tracker.test/v3/issues/Q%2F1/links/1",
			]);
			for (const request of requests)
				expect(request.auth).toBe("OAuth ambient-secret");
			expect(JSON.parse(requests[3]?.body ?? "{}")).toEqual({
				relationship: "relates",
				issue: "Q/2",
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("routes POST 422/500 as one safe JSON error without retrying", async () => {
		const originalFetch = globalThis.fetch;
		for (const status of [422, 500]) {
			let calls = 0;
			globalThis.fetch = (async () => {
				calls += 1;
				return new Response("body-secret-token and request-body", { status });
			}) as unknown as typeof fetch;
			const result = context();
			result.streams.config = {
				env: {
					YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
					YANDEX_TRACKER_TOKEN: "secret-token",
					YANDEX_TRACKER_ORG_ID: "org",
				},
			};
			try {
				await expect(
					runCli(
						[
							"--json",
							"links",
							"add",
							"Q",
							"--relationship",
							"relates",
							"--linked-issue",
							"Q2",
						],
						result.streams,
					),
				).rejects.toBeDefined();
				const output = JSON.parse(result.read().stdout);
				expect(output).toMatchObject({
					ok: false,
					error: { code: status === 422 ? "VALIDATION_ERROR" : "API_ERROR" },
				});
				expect(result.read().stdout).not.toContain("body-secret-token");
				expect(result.read().stdout).not.toContain("request-body");
				expect(result.read().stdout).not.toContain("secret-token");
				expect(calls).toBe(1);
			} finally {
				globalThis.fetch = originalFetch;
			}
		}
	});

	test("preflight rejects missing, duplicate, unsafe, and unconfirmed mutations before env", async () => {
		for (const args of [
			[
				"--json",
				"links",
				"add",
				"Q-1",
				"--relationship",
				"relates",
				"--linked-issue",
				"Q-2",
				"--linked-issue",
				"Q-3",
				"--dry-run",
			],
			[
				"--json",
				"links",
				"add",
				"Q-1",
				"--relationship",
				"invalid",
				"--linked-issue",
				"Q-2",
				"--dry-run",
			],
			["--json", "links", "delete", "Q-1", "9"],
			["--json", "links", "delete", "Q-1", "\ud800", "--dry-run"],
		]) {
			let loads = 0;
			const result = context();
			const code = await main(
				args,
				async () => {
					loads += 1;
				},
				result.streams,
			);
			expect(code).not.toBe(0);
			expect(loads).toBe(0);
			expect(result.read().stdout).toContain('"ok": false');
		}
	});
});
