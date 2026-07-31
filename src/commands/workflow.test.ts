import { afterEach, describe, expect, test } from "bun:test";
import { runCli } from "../cli.ts";
import type { CommandContext } from "./types.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("workflow commands", () => {
	test("lists transitions in plain and global/local JSON modes", async () => {
		for (const args of [
			["transitions", "BTB-1"],
			["--json", "transitions", "BTB-1"],
			["transitions", "--json", "BTB-1"],
			["transitions", "BTB-1", "--json"],
		]) {
			const requests: Request[] = [];
			globalThis.fetch = mockFetch(requests) as typeof fetch;
			const output = createOutput();
			await runCli(args, { ...output.context, config: testConfig() });
			const value = JSON.parse(output.stdout());
			if (args.includes("--json")) {
				expect(value).toMatchObject({
					schemaVersion: 1,
					ok: true,
					data: [{ id: "close", to: { key: "closed" } }],
				});
			} else {
				expect(value).toEqual([{ id: "close", to: { id: 4, key: "closed" } }]);
			}
			expect(requests).toHaveLength(1);
			expect(requests[0]?.method).toBe("GET");
			expect(output.stderr()).toBe("");
		}
	});

	test("sets status through one mocked GET and POST with an alias and resolution", async () => {
		const requests: Request[] = [];
		globalThis.fetch = mockFetch(requests) as typeof fetch;
		const output = createOutput();
		await runCli(
			[
				"status",
				"BTB-1",
				"review",
				"--status-map",
				'{"review":"closed"}',
				"--resolution",
				"fixed",
				"--json",
			],
			{ ...output.context, config: testConfig() },
		);
		expect(JSON.parse(output.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: true,
			data: [{ id: "close", to: { key: "closed" } }],
		});
		expect(
			requests.map(
				(request) => `${request.method} ${new URL(request.url).pathname}`,
			),
		).toEqual([
			"GET /v2/issues/BTB-1/transitions",
			"GET /v2/resolutions",
			"POST /v2/issues/BTB-1/transitions/close/_execute",
		]);
		expect(await requests[2]?.json()).toEqual({ resolution: { key: "fixed" } });
		expect(output.stderr()).toBe("");
	});
});

function testConfig() {
	return {
		env: {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
		},
	};
}

function mockFetch(requests: Request[]): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(String(input), init);
		requests.push(request);
		const url = new URL(request.url);
		if (request.method === "POST") {
			return Response.json([{ id: "close", to: { id: 4, key: "closed" } }]);
		}
		if (url.pathname.endsWith("/resolutions")) {
			return Response.json([{ id: 1, key: "fixed", name: "Fixed" }]);
		}
		return Response.json([{ id: "close", to: { id: 4, key: "closed" } }]);
	}) as unknown as typeof fetch;
}

function createOutput(): {
	context: CommandContext;
	stdout: () => string;
	stderr: () => string;
} {
	let stdout = "";
	let stderr = "";
	return {
		context: {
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
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}
