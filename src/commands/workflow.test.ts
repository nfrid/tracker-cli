import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

	test("preserves leading-dash and extra-equals workflow values", async () => {
		const requests: Request[] = [];
		globalThis.fetch = mockFetch(requests, {
			transitionKey: "--closed=done",
			resolutionKey: "--fixed=why",
		}) as typeof fetch;
		const output = createOutput();
		await runCli(
			[
				"status",
				"BTB-1",
				"review",
				"--resolution=--fixed=why",
				'--status-map={"review":"--closed=done"}',
				"--json",
			],
			{ ...output.context, config: testConfig() },
		);
		expect(await requests[2]?.json()).toEqual({
			resolution: { key: "--fixed=why" },
		});
		expect(requests).toHaveLength(3);
		expect(output.stderr()).toBe("");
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

	test("supports project, environment, and CLI status-map precedence", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-workflow-"),
		);
		try {
			writeFileSync(
				join(root, ".tracker.json"),
				'{"statusMap":{"review":"project"}}',
			);
			const cases = [
				{
					args: ["status", "BTB-1", "review"],
					env: testConfig().env,
					transitionKey: "project",
				},
				{
					args: ["status", "BTB-1", "review"],
					env: {
						...testConfig().env,
						YANDEX_TRACKER_STATUS_MAP: '{"review":"environment"}',
					},
					transitionKey: "environment",
				},
				{
					args: ["status", "BTB-1", "review", '--status-map={"review":"cli"}'],
					env: {
						...testConfig().env,
						YANDEX_TRACKER_STATUS_MAP: '{"review":"environment"}',
					},
					transitionKey: "cli",
				},
			] as const;
			for (const item of cases) {
				const requests: Request[] = [];
				globalThis.fetch = mockFetch(requests, {
					transitionKey: item.transitionKey,
				}) as typeof fetch;
				const output = createOutput();
				await runCli([...item.args], {
					...output.context,
					config: { cwd: root, env: item.env },
				});
				expect(
					new URL(requests[0]?.url ?? "https://invalid").pathname,
				).toContain("/transitions");
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps status response shapes and empty output stable", async () => {
		for (const [executeResponse, expected] of [
			["array", [{ id: "close", to: { id: 4, key: "closed" } }]],
			["legacy", { key: "BTB-1" }],
			["empty", null],
		] as const) {
			const requests: Request[] = [];
			globalThis.fetch = mockFetch(requests, {
				executeResponse,
			}) as typeof fetch;
			const output = createOutput();
			const args =
				executeResponse === "array"
					? ["--json", "status", "BTB-1", "closed"]
					: executeResponse === "legacy"
						? ["status", "--json", "BTB-1", "closed"]
						: ["status", "BTB-1", "closed", "--json"];
			await runCli(args, {
				...output.context,
				config: testConfig(),
			});
			expect(JSON.parse(output.stdout())).toMatchObject({
				schemaVersion: 1,
				ok: true,
				data: expected,
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
			expect(requests.map((request) => request.method)).toEqual([
				"GET",
				"POST",
			]);
		}
	});

	test("redacts workflow response secrets without changing request execution", async () => {
		const requests: Request[] = [];
		globalThis.fetch = mockFetch(requests, {
			executePayload: { secret: "test-token", org: "org-1" },
		}) as typeof fetch;
		const output = createOutput();
		await runCli(["--json", "status", "BTB-1", "closed"], {
			...output.context,
			config: testConfig(),
		});
		expect(output.stdout()).not.toContain("test-token");
		expect(output.stdout()).not.toContain("org-1");
		expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
		expect(output.stderr()).toBe("");
	});

	test("rejects unsafe choices and invalid resolutions without POST", async () => {
		for (const options of [
			{
				transitions: [
					{
						id: "closed",
						to: { id: "closed", key: "open", display: "closed" },
					},
				],
			},
			{
				transitions: [
					{ id: "one", to: { id: 1, key: "closed" } },
					{ id: "two", to: { id: 2, key: "closed" } },
				],
			},
		] as const) {
			const requests: Request[] = [];
			globalThis.fetch = mockFetch(requests, options) as typeof fetch;
			const output = createOutput();
			await expect(
				runCli(["--json", "status", "BTB-1", "closed"], {
					...output.context,
					config: testConfig(),
				}),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout()).error.code).toBe("INVALID_TRANSITION");
			expect(requests).toHaveLength(1);
		}

		for (const resolutions of [
			[{ id: 1, key: "fixed", name: "Fixed" }],
			[
				{ id: 1, key: "fixed", name: "Fixed" },
				{ id: 2, key: "fixed", name: "Fixed" },
			],
		] as const) {
			const requests: Request[] = [];
			globalThis.fetch = mockFetch(requests, { resolutions }) as typeof fetch;
			const output = createOutput();
			await expect(
				runCli(
					["--json", "status", "BTB-1", "closed", "--resolution", "missing"],
					{
						...output.context,
						config: testConfig(),
					},
				),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout()).error.code).toBe("INVALID_TRANSITION");
			expect(requests.map((request) => request.method)).toEqual(["GET", "GET"]);
		}
	});

	test("maps narrow resolution-required 422s and redacts one JSON document", async () => {
		for (const [body, code, resolutions] of [
			['{"message":"resolution is required"}', "INVALID_TRANSITION", true],
			["resolution обязателен", "INVALID_TRANSITION", true],
			['{"message":"resolution не указан"}', "INVALID_TRANSITION", true],
			[
				'{"field":"resolution","message":"is required"}',
				"INVALID_TRANSITION",
				true,
			],
			['{"path":"resolution","error":"missing"}', "INVALID_TRANSITION", true],
			["resolution обязательна", "INVALID_TRANSITION", true],
			[
				'[{"field":"resolution","reason":"не указан"}]',
				"INVALID_TRANSITION",
				true,
			],
			[
				'{"field":"resolution","message":"optional"}',
				"VALIDATION_ERROR",
				false,
			],
			["resolution isn't required", "VALIDATION_ERROR", false],
			["resolution is not missing", "VALIDATION_ERROR", false],
			["resolution not mandatory", "VALIDATION_ERROR", false],
			["resolution не обязательна", "VALIDATION_ERROR", false],
			["resolution не требуется", "VALIDATION_ERROR", false],
			[
				'{"field":"resolution","message":"not required"}',
				"VALIDATION_ERROR",
				false,
			],
			[
				'{"resolution":"fixed","comment":"required"}',
				"VALIDATION_ERROR",
				false,
			],
		] as const) {
			const requests: Request[] = [];
			globalThis.fetch = mockFetch(requests, {
				executeError: { status: 422, body },
			}) as typeof fetch;
			const output = createOutput();
			await expect(
				runCli(["--json", "status", "BTB-1", "closed"], {
					...output.context,
					config: testConfig(),
				}),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout()).error.code).toBe(code);
			expect(requests.map((request) => request.method)).toEqual(
				resolutions ? ["GET", "POST", "GET"] : ["GET", "POST"],
			);
			expect(
				requests.filter((request) => request.method === "POST"),
			).toHaveLength(1);
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stdout()).not.toContain(body);
			expect(output.stderr()).toBe("");
		}
	});
});

type WorkflowMockOptions = {
	transitionKey?: string;
	resolutionKey?: string;
	transitions?: readonly unknown[];
	resolutions?: readonly unknown[];
	executeResponse?: "array" | "legacy" | "empty";
	executePayload?: unknown;
	executeError?: { status: number; body: string };
};

function testConfig() {
	return {
		env: {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
		},
	};
}

function mockFetch(
	requests: Request[],
	options: WorkflowMockOptions = {},
): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(String(input), init);
		requests.push(request);
		const url = new URL(request.url);
		if (request.method === "POST") {
			if (options.executeError !== undefined) {
				return new Response(options.executeError.body, {
					status: options.executeError.status,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (options.executePayload !== undefined) {
				return Response.json(options.executePayload);
			}
			switch (options.executeResponse) {
				case "empty":
					return new Response(null, { status: 204 });
				case "legacy":
					return Response.json({ key: "BTB-1" });
				default:
					return Response.json([
						{
							id: "close",
							to: {
								id: 4,
								key: options.transitionKey ?? "closed",
							},
						},
					]);
			}
		}
		if (url.pathname.endsWith("/resolutions")) {
			return Response.json(
				options.resolutions ?? [
					{ id: 1, key: options.resolutionKey ?? "fixed", name: "Fixed" },
				],
			);
		}
		return Response.json(
			options.transitions ?? [
				{
					id: "close",
					to: { id: 4, key: options.transitionKey ?? "closed" },
				},
			],
		);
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
