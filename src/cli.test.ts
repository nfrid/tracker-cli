import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommanderError } from "commander";
import { formatCliError, getCliExitCode, runCli } from "./cli.ts";
import type { CommandContext } from "./commands/types.ts";
import { CliError } from "./errors.ts";
import { TrackerApiError } from "./tracker/client.ts";

const originalFetch = globalThis.fetch;
const originalEnv = {
	baseUrl: Bun.env.YANDEX_TRACKER_BASE_URL,
	cloudOrgId: Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
	orgId: Bun.env.YANDEX_TRACKER_ORG_ID,
	token: Bun.env.YANDEX_TRACKER_TOKEN,
	tokenType: Bun.env.YANDEX_TRACKER_TOKEN_TYPE,
};

beforeEach(() => {
	Bun.env.YANDEX_TRACKER_BASE_URL = "https://tracker.example/v2";
	Bun.env.YANDEX_TRACKER_ORG_ID = "org-1";
	Bun.env.YANDEX_TRACKER_TOKEN = "test-token";
	Bun.env.YANDEX_TRACKER_TOKEN_TYPE = "oauth";
	delete Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	restoreEnv("YANDEX_TRACKER_BASE_URL", originalEnv.baseUrl);
	restoreEnv("YANDEX_TRACKER_CLOUD_ORG_ID", originalEnv.cloudOrgId);
	restoreEnv("YANDEX_TRACKER_ORG_ID", originalEnv.orgId);
	restoreEnv("YANDEX_TRACKER_TOKEN", originalEnv.token);
	restoreEnv("YANDEX_TRACKER_TOKEN_TYPE", originalEnv.tokenType);
});

describe("runCli", () => {
	test("rejects bare config in both JSON positions without help output", async () => {
		for (const args of [
			["--json", "config"],
			["config", "--json"],
		]) {
			const output = createOutput();
			await expect(runCli(args, output.context)).rejects.toThrow();
			expect(JSON.parse(output.stdout())).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}
	});

	test("supports JSON config show and check in global and local positions", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-cli-"),
		);
		writeFileSync(join(root, ".tracker.json"), '{"queue":"BTB","boardId":42}');
		const env = {
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
		};
		try {
			for (const operation of ["show", "check"] as const) {
				for (const args of [
					["--json", "config", operation],
					["config", "--json", operation],
					["config", operation, "--json"],
				]) {
					const output = createOutput();
					await runCli(args, {
						...output.context,
						config: { cwd: root, env },
					});
					const document = JSON.parse(output.stdout());
					expect(document).toMatchObject({
						schemaVersion: 1,
						ok: true,
						data: operation === "check" ? { valid: true } : {},
					});
					expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
					expect(output.stderr()).toBe("");
				}
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("snapshots proxy credentials before success and 422 error output", async () => {
		const target: Record<string, string | undefined> = {
			YANDEX_TRACKER_BOARD_ID: "1",
			YANDEX_TRACKER_ORG_ID: "org-1",
			YANDEX_TRACKER_TOKEN_TYPE: "oauth",
		};
		Object.defineProperty(target, "YANDEX_TRACKER_TOKEN", {
			configurable: true,
			enumerable: false,
			value: "safe-token",
			writable: true,
		});
		let reads = 0;
		const environment = new Proxy(target, {
			get() {
				reads += 1;
				return undefined;
			},
		});
		const success = createOutput();
		const original = globalThis.fetch;
		try {
			globalThis.fetch = (async () => {
				target.YANDEX_TRACKER_TOKEN = "changed-token";
				return Response.json([{ id: 1, name: "safe-token" }]);
			}) as unknown as typeof fetch;
			await runCli(["--json", "sprints", "list"], {
				...success.context,
				config: { env: environment },
			});
			expect(reads).toBe(0);
			expect(JSON.parse(success.stdout()).data[0].name).toBe("[REDACTED]");

			Object.defineProperty(target, "YANDEX_TRACKER_TOKEN", {
				configurable: true,
				enumerable: false,
				value: "safe-token",
				writable: true,
			});
			const failure = createOutput();
			globalThis.fetch = (async () => {
				target.YANDEX_TRACKER_TOKEN = "changed-again";
				return new Response("safe-token", {
					status: 422,
					statusText: "safe-token",
				});
			}) as unknown as typeof fetch;
			await expect(
				runCli(["--json", "sprints", "list"], {
					...failure.context,
					config: { env: environment },
				}),
			).rejects.toThrow();
			expect(reads).toBe(0);
			expect(failure.stdout()).not.toContain("safe-token");
		} finally {
			globalThis.fetch = original;
		}
	});

	test("writes one generic JSON error when full context snapshot fails", async () => {
		const output = createOutput();
		let reads = 0;
		Object.defineProperty(output.context, "config", {
			get: () => {
				reads += 1;
				throw new Error("config getter invoked");
			},
		});
		await expect(
			runCli(["--json", "sprints", "list"], output.context),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(reads).toBe(0);
		expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
		expect(JSON.parse(output.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
	});

	test("maps invalid CLI config overrides to one JSON argument error", async () => {
		for (const args of [
			["--json", "config", "show", "--board-id", "nope"],
			["config", "--json", "show", "--queue", ""],
			["config", "show", "--status-map", "not-json", "--json"],
		]) {
			const output = createOutput();
			await expect(
				runCli(args, {
					...output.context,
					config: {
						env: {
							YANDEX_TRACKER_TOKEN: "test-token",
							YANDEX_TRACKER_ORG_ID: "org-1",
						},
					},
				}),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout())).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}
	});

	test("keeps malformed project paths in safe JSON config errors", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-cli-"),
		);
		const projectPath = join(root, ".tracker.json");
		const fileContents = '{"token":"project-secret",';
		writeFileSync(projectPath, fileContents);
		try {
			const output = createOutput();
			await expect(
				runCli(["--json", "config", "show"], {
					...output.context,
					config: { cwd: root, env: {} },
				}),
			).rejects.toThrow();
			const document = JSON.parse(output.stdout());
			expect(document).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: {
					code: "CONFIG_ERROR",
					message: expect.stringContaining(projectPath),
				},
			});
			expect(output.stdout()).not.toContain(fileContents);
			expect(output.stdout()).not.toContain("project-secret");
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("redacts configured values from human API error details", () => {
		Bun.env.YANDEX_TRACKER_ORG_ID = "org/one";
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID = "cloud two";
		const message = formatCliError(
			new TrackerApiError("failed", 500, "org/one cloud%20two test-token"),
		);
		expect(message).not.toContain("org/one");
		expect(message).not.toContain("cloud%20two");
		expect(message).not.toContain("test-token");
	});

	test("redacts context env secrets from human API errors before escaping controls", () => {
		const message = formatCliError(
			new TrackerApiError(
				"token=context-token org=context-org cloud=context-cloud\u001b[31m\r\n",
				500,
			),
			{
				color: "always",
				isTTY: true,
				environment: {
					YANDEX_TRACKER_TOKEN: "context-token",
					YANDEX_TRACKER_ORG_ID: "context-org",
					YANDEX_TRACKER_CLOUD_ORG_ID: "context-cloud",
				},
			},
		);
		expect(message).not.toContain("context-token");
		expect(message).not.toContain("context-org");
		expect(message).not.toContain("context-cloud");
		expect(message).toContain("\\u001b");
		expect(message).not.toContain("\r");
	});
	test("redacts configured secrets from legacy and JSON success output", async () => {
		Bun.env.YANDEX_TRACKER_ORG_ID = "org/one";
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID = "cloud two";
		mockSecretIssueFetch();
		const legacy = createOutput();
		await runCli(
			["issue", "BTB-1", "--fields", "summary", "--raw"],
			legacy.context,
		);
		expect(legacy.stdout()).toContain("ordinary");
		expect(legacy.stdout()).not.toContain("test-token");
		expect(legacy.stdout()).not.toContain("org/one");
		expect(legacy.stdout()).not.toContain("cloud%20two");

		mockSecretIssueFetch();
		const json = createOutput();
		await runCli(
			["--json", "issue", "BTB-1", "--fields", "summary", "--raw"],
			json.context,
		);
		expect(json.stdout()).toContain("ordinary");
		expect(json.stdout()).not.toContain("test-token");
		expect(json.stdout()).not.toContain("org/one");
		expect(json.stdout()).not.toContain("cloud%20two");
	});

	test("keeps the formatted issue output contract", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(
			["issue", "BTB-1", "--fields", "summary,assignee"],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			summary: "Inspect linked work",
			assignee: "Ada Lovelace",
		});
		expect(output.stderr()).toBe("");
	});

	test("keeps raw issue references when requested", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(
			["issue", "BTB-1", "--fields", "summary,assignee", "--raw"],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			summary: "Inspect linked work",
			assignee: {
				display: "Ada Lovelace",
				cloudUid: "hidden",
			},
		});
		expect(output.stderr()).toBe("");
	});

	test("wraps formatted output for every normal --json placement", async () => {
		for (const args of [
			["--json", "issue", "BTB-1"],
			["issue", "--json", "BTB-1"],
			["issue", "BTB-1", "--json"],
		]) {
			mockIssueFetch();
			const output = createOutput();

			await runCli(args, output.context);

			expect(JSON.parse(output.stdout())).toEqual({
				schemaVersion: 1,
				ok: true,
				data: {
					summary: "Inspect linked work",
					comments: [],
					mergeRequests: null,
				},
			});
			expect(output.stderr()).toBe("");
		}
	});

	test("wraps raw issue data without changing its contents", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(
			["--json", "issue", "BTB-1", "--fields", "summary,assignee", "--raw"],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: true,
			data: {
				summary: "Inspect linked work",
				assignee: {
					display: "Ada Lovelace",
					cloudUid: "hidden",
				},
			},
		});
	});

	test("reports when an issue has no attachment links", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(["attachments", "BTB-1"], output.context);

		expect(output.stdout()).toBe("No attachment links found.\n");
		expect(output.stderr()).toBe("");
	});

	test("uses null as the deliberate JSON value for no attachments", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(["attachments", "--json", "BTB-1"], output.context);

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: true,
			data: null,
		});
		expect(output.stderr()).toBe("");
	});

	test("help and version snapshot streams without inspecting config", async () => {
		for (const args of [["--json", "--help"], ["--version"]]) {
			const output = createOutput();
			let reads = 0;
			Object.defineProperty(output.context, "config", {
				get: () => {
					reads += 1;
					throw new Error("config getter invoked");
				},
			});
			await runCli(args, output.context);
			expect(reads).toBe(0);
			expect(output.stdout()).not.toBe("");
			expect(output.stderr()).toBe("");
		}

		const malformed = createOutput();
		Object.defineProperty(malformed.context, "config", {
			value: { env: { [Symbol("polluted")]: "secret" } },
		});
		await runCli(["--json", "--help"], malformed.context);
		expect(malformed.stdout()).not.toBe("");
	});

	test("routes help to stdout without diagnostics", async () => {
		const output = createOutput();

		await runCli(["--help"], output.context);

		expect(output.stdout()).toContain("Usage: tracker-cli");
		expect(output.stderr()).toBe("");
	});

	test("reconstructs create values beginning with dashes and preserves generic RHS", async () => {
		const output = createOutput();
		await runCli(
			[
				"create",
				"--summary=--summary",
				"--description=--description",
				"--queue=--queue",
				"--tag=--tag",
				"--field=custom=--value=tail",
				"--dry-run",
			],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			method: "POST",
			path: "/issues",
			body: {
				summary: "--summary",
				description: "--description",
				queue: "--queue",
				tags: ["--tag"],
				custom: "--value=tail",
			},
		});
		expect(output.stderr()).toBe("");
	});

	test("supports create dry-run plain and JSON positions without auth or fetch", async () => {
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		const env = {};
		for (const args of [
			[
				"create",
				"--field",
				"summary=Generic",
				"--field",
				"queue=GEN",
				"--dry-run",
			],
			["--json", "create", "--summary", "S", "--queue", "Q", "--dry-run"],
			["create", "--json", "--summary", "S", "--queue", "Q", "--dry-run"],
		]) {
			const output = createOutput();
			await runCli(args, { ...output.context, config: { env } });
			const document = JSON.parse(output.stdout());
			if (args.includes("--json")) {
				expect(document).toMatchObject({
					schemaVersion: 1,
					ok: true,
					data: { method: "POST", path: "/issues" },
				});
			} else {
				expect(document).toEqual({
					method: "POST",
					path: "/issues",
					body: { summary: "Generic", queue: "GEN" },
				});
			}
			expect(output.stderr()).toBe("");
		}
		expect(fetchCalls).toBe(0);
	});

	test("resolves create queue precedence through project-only fallback", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-create-"),
		);
		writeFileSync(join(root, ".tracker.json"), '{"queue":"PROJECT"}');
		try {
			const cases: Array<[string[], Record<string, string>, string]> = [
				[["create", "--summary", "S", "--dry-run"], {}, "PROJECT"],
				[
					["create", "--summary", "S", "--dry-run"],
					{ YANDEX_TRACKER_QUEUE: "ENV" },
					"ENV",
				],
				[
					["create", "--summary", "S", "--field", "queue=GEN", "--dry-run"],
					{ YANDEX_TRACKER_QUEUE: "ENV" },
					"GEN",
				],
				[
					[
						"--queue",
						"GLOBAL",
						"create",
						"--summary",
						"S",
						"--field",
						"queue=GEN",
						"--dry-run",
					],
					{ YANDEX_TRACKER_QUEUE: "ENV" },
					"GLOBAL",
				],
			];
			for (const [args, env, expectedQueue] of cases) {
				const output = createOutput();
				await runCli(args, {
					...output.context,
					config: { cwd: root, env },
				});
				expect(JSON.parse(output.stdout()).body.queue).toBe(expectedQueue);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("builds all typed create fields over generic collisions", async () => {
		const output = createOutput();
		await runCli(
			[
				"create",
				"--summary",
				" summary ",
				"--description",
				"exact\nbody",
				"--queue",
				" queue ",
				"--type",
				" Type ",
				"--priority",
				" Priority ",
				"--assignee",
				" assignee ",
				"--parent",
				" parent ",
				"--sprint",
				" sprint ",
				"--tag",
				" tag-one ",
				"--tag",
				"tag-two",
				"--field",
				"summary=generic",
				"--field",
				"description=generic",
				"--field",
				"queue=generic",
				"--field",
				"type=generic",
				"--field",
				"priority=generic",
				"--field",
				"assignee=generic",
				"--field",
				"parent=generic",
				"--field",
				'sprint:="generic"',
				"--field",
				'tags:=["generic"]',
				"--dry-run",
			],
			output.context,
		);
		expect(JSON.parse(output.stdout()).body).toEqual({
			summary: " summary ",
			description: "exact\nbody",
			queue: "queue",
			type: "Type",
			priority: "Priority",
			assignee: "assignee",
			parent: "parent",
			sprint: ["sprint"],
			tags: ["tag-one", "tag-two"],
		});
	});

	test("reads exact, empty, conflicting, and missing create descriptions", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-create-"),
		);
		const path = join(root, "description.txt");
		const emptyPath = join(root, "empty.txt");
		writeFileSync(path, "  exact\n\ncontent  ", "utf8");
		writeFileSync(emptyPath, "", "utf8");
		try {
			for (const [file, expected] of [
				[path, "  exact\n\ncontent  "],
				[emptyPath, ""],
			] as const) {
				const output = createOutput();
				await runCli(
					[
						"create",
						"--summary",
						"S",
						"--queue",
						"Q",
						"--description-file",
						file,
						"--dry-run",
					],
					output.context,
				);
				expect(JSON.parse(output.stdout()).body.description).toBe(expected);
			}

			const conflict = createOutput();
			await expect(
				runCli(
					[
						"--json",
						"create",
						"--summary",
						"S",
						"--queue",
						"Q",
						"--description",
						"inline",
						"--description-file",
						path,
					],
					conflict.context,
				),
			).rejects.toThrow();
			expect(JSON.parse(conflict.stdout())).toMatchObject({
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(conflict.stderr()).toBe("");

			const missing = createOutput();
			const missingPath = join(root, "missing.txt");
			await expect(
				runCli(
					[
						"--json",
						"create",
						"--summary",
						"S",
						"--queue",
						"Q",
						"--description-file",
						missingPath,
					],
					missing.context,
				),
			).rejects.toThrow();
			expect(JSON.parse(missing.stdout())).toMatchObject({
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(missing.stdout()).toContain(missingPath);
			expect(missing.stderr()).toBe("");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("posts live creates once and returns the response envelope", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			const request = new Request(String(input), init);
			requests.push(request);
			return Response.json({ key: "BTB-1" });
		}) as unknown as typeof fetch;
		const output = createOutput();
		await runCli(["--json", "create", "--summary", "S", "--queue", "Q"], {
			...output.context,
			config: {
				env: {
					YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
					YANDEX_TRACKER_TOKEN: "token",
					YANDEX_TRACKER_ORG_ID: "org",
				},
			},
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]?.method).toBe("POST");
		expect(requests[0]?.url).toBe("https://tracker.example/v2/issues");
		expect(await requests[0]?.json()).toEqual({ summary: "S", queue: "Q" });
		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: true,
			data: { key: "BTB-1" },
		});
	});

	test("redacts credentials from create dry-run and live output", async () => {
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "context-token",
			YANDEX_TRACKER_ORG_ID: "context-org",
		};
		const dry = createOutput();
		await runCli(
			[
				"--json",
				"create",
				"--summary",
				"context-token",
				"--queue",
				"Q",
				"--dry-run",
			],
			{ ...dry.context, config: { env } },
		);
		expect(dry.stdout()).not.toContain("context-token");

		globalThis.fetch = (async () =>
			Response.json({
				secret: "context-token",
				org: "context-org",
			})) as unknown as typeof fetch;
		const live = createOutput();
		await runCli(["create", "--summary", "S", "--queue", "Q"], {
			...live.context,
			config: { env },
		});
		expect(live.stdout()).not.toContain("context-token");
		expect(live.stdout()).not.toContain("context-org");
	});

	test("maps create invalid arguments and API validation to one JSON document", async () => {
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		};
		for (const args of [
			["--json", "create", "--summary", "S", "--queue", "Q", "--field", "bad"],
			[
				"create",
				"--json",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--field",
				"x:=bad",
			],
		]) {
			const output = createOutput();
			await expect(
				runCli(args, { ...output.context, config: { env } }),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout())).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}

		globalThis.fetch = (async () =>
			Response.json(
				{ error: "bad fields" },
				{ status: 422 },
			)) as unknown as typeof fetch;
		const validation = createOutput();
		await expect(
			runCli(["--json", "create", "--summary", "S", "--queue", "Q"], {
				...validation.context,
				config: { env },
			}),
		).rejects.toBeInstanceOf(TrackerApiError);
		expect(JSON.parse(validation.stdout())).toMatchObject({
			error: { code: "VALIDATION_ERROR" },
		});
		expect(validation.stderr()).toBe("");
	});

	test("rejects invalid create JSON with one document and no stderr", async () => {
		const output = createOutput();
		await expect(
			runCli(
				[
					"create",
					"--json",
					"--summary",
					"S",
					"--queue",
					"Q",
					"--field",
					"x:=bad",
				],
				output.context,
			),
		).rejects.toThrow();
		expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
		expect(output.stderr()).toBe("");
	});

	test("rejects a missing issue key without writing data", async () => {
		const output = createOutput();

		await expect(runCli(["issue"], output.context)).rejects.toThrow(
			"missing required argument 'issue-key'",
		);
		expect(output.stdout()).toBe("");
	});

	test("writes one argument error envelope with no stderr data", async () => {
		const output = createOutput();

		await expect(runCli(["--json", "issue"], output.context)).rejects.toThrow();

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: false,
			error: {
				code: "INVALID_ARGUMENT",
				message: expect.any(String),
			},
		});
		expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
		expect(output.stderr()).toBe("");
	});

	test("maps auth failures and excludes raw response secrets", async () => {
		globalThis.fetch = (async () =>
			Response.json(
				{ token: "test-token", error: "unauthorized" },
				{ status: 401 },
			)) as unknown as typeof fetch;
		const output = createOutput();

		await expect(
			runCli(["issue", "BTB-1", "--json"], output.context),
		).rejects.toBeInstanceOf(TrackerApiError);

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: false,
			error: {
				code: "AUTH_ERROR",
				message: "Tracker authentication failed",
			},
		});
		expect(output.stdout()).not.toContain("test-token");
		expect(output.stderr()).toBe("");
	});

	test("maps not-found failures to a stable envelope code", async () => {
		globalThis.fetch = (async () =>
			Response.json(
				{ error: "not found" },
				{ status: 404 },
			)) as unknown as typeof fetch;
		const output = createOutput();

		await expect(
			runCli(["--json", "issue", "BTB-404"], output.context),
		).rejects.toBeInstanceOf(TrackerApiError);

		expect(JSON.parse(output.stdout()).error.code).toBe("NOT_FOUND");
		expect(output.stderr()).toBe("");
	});

	test("maps configuration validation failures without exposing values", async () => {
		delete Bun.env.YANDEX_TRACKER_TOKEN;
		const output = createOutput();

		await expect(
			runCli(["issue", "BTB-1", "--json"], output.context),
		).rejects.toThrow();

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: false,
			error: {
				code: "CONFIG_ERROR",
				message: "Tracker configuration is invalid",
			},
		});
		expect(output.stderr()).toBe("");
	});

	test("runs plain and JSON search/count with exact API placement", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			requests.push(request);
			if (request.url.endsWith("/_count")) return Response.json({ count: 1 });
			return Response.json([{ key: "BTB-1" }], {
				headers: { "X-Total-Pages": "1" },
			});
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
		};

		const plain = createOutput();
		await runCli(
			["search", "--queue", "BTB", "--fields", "key", "--limit", "1"],
			{
				...plain.context,
				config: { env },
			},
		);
		expect(JSON.parse(plain.stdout())).toEqual([{ key: "BTB-1" }]);
		expect(new URL(requests[0]?.url ?? "").toString()).toBe(
			"https://tracker.example/v2/issues/_search?page=1&perPage=1&fields=key",
		);
		expect(await requests[0]?.json()).toEqual({
			query: 'Queue: "BTB" Resolution: empty()',
		});

		const globalJson = createOutput();
		await runCli(["--json", "search", "--queue", "BTB", "--limit", "1"], {
			...globalJson.context,
			config: { env },
		});
		expect(JSON.parse(globalJson.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: true,
			data: [{ key: "BTB-1" }],
		});

		const localJsonCount = createOutput();
		await runCli(["search", "--json", "--queue", "BTB", "--count"], {
			...localJsonCount.context,
			config: { env },
		});
		expect(JSON.parse(localJsonCount.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: true,
			data: 1,
		});
		expect(
			requests.filter((request) => request.url.endsWith("/_count")),
		).toHaveLength(1);
	});

	test("redacts context-injected credentials from plain and JSON search output", async () => {
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "  context-token  ",
			YANDEX_TRACKER_ORG_ID: " context/org ",
			YANDEX_TRACKER_CLOUD_ORG_ID: "context-cloud",
		};
		globalThis.fetch = (async () =>
			Response.json([
				{
					ordinary: "ordinary-data",
					token: "context-token",
					org: "context/org",
					encoded: "context%2Forg",
					labeled:
						"token=context-token org=context/org cloud-org=context-cloud",
				},
			])) as unknown as typeof fetch;

		const plain = createOutput();
		await runCli(["search", "--query", "Queue: BTB", "--limit", "1"], {
			...plain.context,
			config: { env },
		});
		const plainData = JSON.parse(plain.stdout())[0];
		expect(plainData).toEqual({
			ordinary: "ordinary-data",
			token: "[REDACTED]",
			org: "[REDACTED]",
			encoded: "[REDACTED]",
			labeled: "token=[REDACTED] org=[REDACTED] cloud-org=[REDACTED]",
		});
		expect(plain.stdout()).not.toContain("context-token");
		expect(plain.stdout()).not.toContain("context/org");

		const json = createOutput();
		await runCli(
			["search", "--json", "--query", "Queue: BTB", "--limit", "1"],
			{
				...json.context,
				config: { env },
			},
		);
		const jsonDocument = JSON.parse(json.stdout());
		expect(jsonDocument.data).toEqual([plainData]);
		expect(json.stdout()).not.toContain("context-cloud");
		expect(json.stderr()).toBe("");
	});

	test("resolves project and environment queues and supports raw and closed search", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-search-"),
		);
		writeFileSync(join(root, ".tracker.json"), '{"queue":"PROJECT"}');
		const requests: Request[] = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			requests.push(request);
			return Response.json([{ key: "BTB-1" }], {
				headers: { "X-Total-Pages": "1" },
			});
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
			YANDEX_TRACKER_QUEUE: "ENV",
		};
		try {
			const configured = createOutput();
			await runCli(["search", "--limit", "1"], {
				...configured.context,
				config: { cwd: root, env },
			});
			expect(await requests[0]?.json()).toEqual({
				query: 'Queue: "ENV" Resolution: empty()',
			});

			const explicit = createOutput();
			await runCli(["--queue", "CLI", "search", "--closed", "--limit", "1"], {
				...explicit.context,
				config: { cwd: root, env },
			});
			expect(await requests[1]?.json()).toEqual({
				query: 'Queue: "CLI" Resolution: notEmpty()',
			});

			const { YANDEX_TRACKER_QUEUE: _projectQueue, ...projectEnv } = env;
			const project = createOutput();
			await runCli(["search", "--limit", "1"], {
				...project.context,
				config: { cwd: root, env: projectEnv },
			});
			expect(await requests[2]?.json()).toEqual({
				query: 'Queue: "PROJECT" Resolution: empty()',
			});

			const raw = createOutput();
			await runCli(
				["search", "--query", "Queue: BTB OR Status: Open", "--limit", "1"],
				{
					...raw.context,
					config: { env: projectEnv },
				},
			);
			expect(await requests[3]?.json()).toEqual({
				query: "Queue: BTB OR Status: Open",
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("describes closed search as resolved-only", async () => {
		const output = createOutput();
		await runCli(["search", "--help"], output.context);
		expect(output.stdout()).toContain("search resolved issues only");
		expect(output.stderr()).toBe("");
	});

	test("writes one JSON error for invalid search arguments and config", async () => {
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "test-token",
			YANDEX_TRACKER_ORG_ID: "org-1",
		};
		for (const args of [
			["--json", "search", "--fields", "all,key"],
			["search", "--json", "--count", "--fields", "key"],
			["search", "--json", "--count", "--sort", "summary:asc"],
			["search", "--json", "--count", "--limit", "1"],
			["search", "--json", "--limit", "0"],
			["search", "--json", "--sort", "summary"],
			["search", "--json", "--query", "raw", "--status", "Open"],
		]) {
			const output = createOutput();
			await expect(
				runCli(args, { ...output.context, config: { env } }),
			).rejects.toThrow();
			const document = JSON.parse(output.stdout());
			expect(document).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}

		const missingQueue = createOutput();
		await expect(
			runCli(["--json", "search"], {
				...missingQueue.context,
				config: { env },
			}),
		).rejects.toThrow();
		expect(JSON.parse(missingQueue.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "CONFIG_ERROR" },
		});
		expect(missingQueue.stderr()).toBe("");
	});
	test("runs update dry-runs in plain and all JSON positions without config or fetch", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-update-dry-"),
		);
		writeFileSync(join(root, ".tracker.json"), "not-json", "utf8");
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		try {
			for (const args of [
				["update", "BTB-1", "--summary", "S", "--dry-run"],
				["--json", "update", "BTB-1", "--summary", "S", "--dry-run"],
				["update", "--json", "BTB-1", "--summary", "S", "--dry-run"],
			]) {
				const output = createOutput();
				await runCli(args, {
					...output.context,
					config: { cwd: root, env: {} },
				});
				const document = JSON.parse(output.stdout());
				if (args.includes("--json")) {
					expect(document).toMatchObject({
						schemaVersion: 1,
						ok: true,
						data: { method: "PATCH", path: "/issues/BTB-1" },
					});
				} else {
					expect(document).toEqual({
						method: "PATCH",
						path: "/issues/BTB-1",
						body: { summary: "S" },
					});
				}
				expect(output.stderr()).toBe("");
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
		expect(fetchCalls).toBe(0);
	});

	test("reconstructs typed update values, generic precedence, and leading dashes", async () => {
		const output = createOutput();
		await runCli(
			[
				"update",
				"BTB-1",
				"--summary=--summary",
				"--description=--description",
				"--queue=--queue",
				"--type=Type",
				"--priority=Priority",
				"--assignee=ada",
				"--parent=BTB-2",
				"--sprint=S1",
				"--tag=--tag",
				"--field=summary=generic",
				"--field=description=generic",
				"--field=queue=generic",
				"--field=type=generic",
				"--field=priority=generic",
				"--field=assignee=generic",
				"--field=parent=generic",
				'--field=sprint:="generic"',
				'--field=tags:=["generic"]',
				"--field=custom=--value=tail",
				"--dry-run",
			],
			output.context,
		);
		expect(JSON.parse(output.stdout()).body).toEqual({
			summary: "--summary",
			description: "--description",
			queue: "--queue",
			type: "Type",
			priority: "Priority",
			assignee: "ada",
			parent: "BTB-2",
			sprint: ["S1"],
			tags: ["--tag"],
			custom: "--value=tail",
		});
	});

	test("sends only explicit root or local update queues", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-update-queue-"),
		);
		writeFileSync(join(root, ".tracker.json"), '{"queue":"PROJECT"}', "utf8");
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
			YANDEX_TRACKER_QUEUE: "ENV",
		};
		try {
			for (const [args, expected] of [
				[["update", "BTB-1", "--summary", "S", "--dry-run"], undefined],
				[
					["--queue", "ROOT", "update", "BTB-1", "--summary", "S", "--dry-run"],
					"ROOT",
				],
				[
					[
						"update",
						"BTB-1",
						"--queue",
						"LOCAL",
						"--summary",
						"S",
						"--dry-run",
					],
					"LOCAL",
				],
				[
					[
						"--queue",
						"ROOT",
						"update",
						"BTB-1",
						"--queue",
						"LOCAL",
						"--summary",
						"S",
						"--dry-run",
					],
					"LOCAL",
				],
			] as const) {
				const output = createOutput();
				await runCli([...args], {
					...output.context,
					config: { cwd: root, env },
				});
				const body = JSON.parse(output.stdout()).body as Record<
					string,
					unknown
				>;
				if (expected === undefined) expect(body).not.toHaveProperty("queue");
				else expect(body.queue).toBe(expected);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("runs combined explicit clears through runCli", async () => {
		const output = createOutput();
		await runCli(
			[
				"update",
				"BTB-1",
				"--unset",
				"assignee",
				"--unset",
				"sprint",
				"--clear-tags",
				"--dry-run",
			],
			output.context,
		);
		expect(JSON.parse(output.stdout()).body).toEqual({
			assignee: null,
			sprint: null,
			tags: [],
		});
	});

	test("reports update errors as one JSON document with empty stderr", async () => {
		for (const args of [
			[
				"--json",
				"update",
				"BTB-1",
				"--unset",
				"assignee",
				"--unset",
				"assignee",
			],
			["update", "--json", "BTB-1", "--unset", "tags"],
			["update", "BTB-1", "--json", "--unset", "assignee", "--assignee", "ada"],
			["--json", "update", "BTB-1", "--clear-tags", "--tag", "tag"],
			["update", "BTB-1", "--json"],
		]) {
			const output = createOutput();
			await expect(runCli(args, output.context)).rejects.toThrow();
			expect(JSON.parse(output.stdout())).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}
	});

	test("reads exact and empty descriptions and rejects conflicts", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-update-desc-"),
		);
		const path = join(root, "description.txt");
		const emptyPath = join(root, "empty.txt");
		writeFileSync(path, "  exact\n\ncontent  ", "utf8");
		writeFileSync(emptyPath, "", "utf8");
		try {
			for (const [file, expected] of [
				[path, "  exact\n\ncontent  "],
				[emptyPath, ""],
			] as const) {
				const output = createOutput();
				await runCli(
					["update", "BTB-1", "--description-file", file, "--dry-run"],
					output.context,
				);
				expect(JSON.parse(output.stdout()).body.description).toBe(expected);
			}
			const conflict = createOutput();
			await expect(
				runCli(
					[
						"--json",
						"update",
						"BTB-1",
						"--description",
						"inline",
						"--description-file",
						path,
					],
					conflict.context,
				),
			).rejects.toThrow();
			expect(JSON.parse(conflict.stdout())).toMatchObject({
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(conflict.stderr()).toBe("");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("sends exact encoded PATCH requests and returns plain and JSON responses", async () => {
		const requests: Request[] = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			requests.push(request);
			return Response.json({ key: "BTB-1", summary: "Updated" });
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		};
		const plain = createOutput();
		await runCli(["update", " BTB/1 ", "--summary", "S"], {
			...plain.context,
			config: { env },
		});
		expect(requests[0]?.method).toBe("PATCH");
		expect(requests[0]?.url).toBe("https://tracker.example/v2/issues/BTB%2F1");
		expect(await requests[0]?.json()).toEqual({ summary: "S" });
		expect(JSON.parse(plain.stdout())).toEqual({
			key: "BTB-1",
			summary: "Updated",
		});

		const json = createOutput();
		await runCli(["--json", "update", "BTB-2", "--description", ""], {
			...json.context,
			config: { env },
		});
		expect(await requests[1]?.json()).toEqual({ description: "" });
		expect(JSON.parse(json.stdout())).toMatchObject({
			schemaVersion: 1,
			ok: true,
			data: { key: "BTB-1" },
		});
		expect(requests).toHaveLength(2);
	});

	test("redacts output while preserving the request body", async () => {
		let sentBody: unknown;
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			sentBody = await request.json();
			return Response.json({ secret: "context-token", org: "context/org" });
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "context-token",
			YANDEX_TRACKER_ORG_ID: "context/org",
		};
		const output = createOutput();
		await runCli(
			["--json", "update", "BTB-1", "--field", "secret=context-token"],
			{ ...output.context, config: { env } },
		);
		expect(sentBody).toEqual({ secret: "context-token" });
		expect(output.stdout()).not.toContain("context-token");
		expect(output.stdout()).not.toContain("context/org");
	});

	test("maps update 422 responses to VALIDATION_ERROR", async () => {
		globalThis.fetch = (async () =>
			Response.json(
				{ error: "invalid" },
				{ status: 422 },
			)) as unknown as typeof fetch;
		const output = createOutput();
		await expect(
			runCli(["--json", "update", "BTB-1", "--summary", "S"], {
				...output.context,
				config: {
					env: {
						YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
						YANDEX_TRACKER_TOKEN: "token",
						YANDEX_TRACKER_ORG_ID: "org",
					},
				},
			}),
		).rejects.toThrow();
		expect(JSON.parse(output.stdout())).toMatchObject({
			error: { code: "VALIDATION_ERROR" },
		});
		expect(output.stderr()).toBe("");
	});
});

describe("getCliExitCode", () => {
	test("preserves Commander and CliError exit codes", () => {
		expect(
			getCliExitCode(new CommanderError(2, "commander.test", "invalid input")),
		).toBe(2);
		expect(getCliExitCode(new CliError("invalid input", 7))).toBe(7);
	});

	test("uses a nonzero fallback for API errors", () => {
		expect(getCliExitCode(new TrackerApiError("failed", 500))).toBe(1);
		expect(getCliExitCode(new Error("failed"))).toBe(1);
	});
});

function mockSecretIssueFetch(): void {
	globalThis.fetch = (async (input) => {
		if (String(input).includes("/comments")) return Response.json([]);
		return Response.json({
			key: "BTB-1",
			summary: "ordinary test-token org/one cloud%20two",
		});
	}) as typeof fetch;
}

function mockIssueFetch(): void {
	globalThis.fetch = (async (input) => {
		const url = String(input);

		if (url.includes("/comments")) {
			return Response.json([]);
		}

		return Response.json({
			key: "BTB-1",
			summary: "Inspect linked work",
			assignee: {
				display: "Ada Lovelace",
				cloudUid: "hidden",
			},
		});
	}) as typeof fetch;
}

function createOutput(): {
	context: CommandContext;
	stdout(): string;
	stderr(): string;
} {
	let stdout = "";
	let stderr = "";

	return {
		context: {
			stdout: {
				write(chunk) {
					stdout += String(chunk);
					return true;
				},
			},
			stderr: {
				write(chunk) {
					stderr += String(chunk);
					return true;
				},
			},
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}

function restoreEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete Bun.env[name];
		return;
	}

	Bun.env[name] = value;
}
