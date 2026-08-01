import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type CliRunner,
	isCommentsMutationDryRun,
	isWorklogsGroupInvocation,
	main,
} from "./bin.ts";
import { runCli } from "./cli.ts";
import type { CommandContext } from "./commands/types.ts";

type CliProcessResult = {
	exitCode: number;
	stdout: string;
	stderr: string;
};

const binPath = new URL("./bin.ts", import.meta.url).pathname;

describe("bin JSON and human error routing", () => {
	test("keeps preflight errors when full context snapshot fails", async () => {
		let stdout = "";
		let stderr = "";
		let reads = 0;
		let loads = 0;
		const streams: CommandContext = {
			stdout: {
				write(value) {
					stdout += String(value);
					return true;
				},
			},
			stderr: {
				write(value) {
					stderr += String(value);
					return true;
				},
			},
		};
		Object.defineProperty(streams, "config", {
			get: () => {
				reads += 1;
				throw new Error("config getter invoked");
			},
		});
		const exitCode = await main(
			["--json", "sprints", "list", "--limit", "bad"],
			async () => {
				loads += 1;
			},
			streams,
		);
		expect(exitCode).not.toBe(0);
		expect(loads).toBe(0);
		expect(reads).toBe(0);
		expect(stderr).toBe("");
		expect(stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(JSON.parse(stdout)).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
	});

	test("rejects semantic argument errors before the environment loader", async () => {
		for (const args of [
			["--json", "issue", "."],
			["--json", "create"],
			["--json", "comments", "list", "."],
			["--json", "status", ".", "open"],
			["--json", "transitions", "."],
			["--json", "create", "--summary", "", "--queue", "Q"],
			["--json", "search", "--query", ""],
			["--json", "attachments", "."],
			["--json", "attachments", "list", "I", "--limit=bad"],
			["--json", "attachments", "download", ".", "7"],
			["--json", "--queue", "attachments", "attachments", "list", "."],
			["--json", "--queue", "attachments", "attachments", "."],
			["--json", "worklogs", "list", "."],
			["--json", "links", "list", "."],
			["--json", "checklist", "list", "."],
			["--json", "--queue", "checklist", "checklist", "list", "."],
			[
				"--json",
				"--status-map",
				"{}",
				"status",
				"I",
				"open",
				"--status-map",
				"bad",
			],
			["--json", "sprints", "get", "."],
		]) {
			let loads = 0;
			let runs = 0;
			const result = await runMain(
				args,
				async () => {
					loads += 1;
				},
				async () => {
					runs += 1;
				},
			);
			expect(result.exitCode).toBe(1);
			expect(loads).toBe(0);
			expect(runs).toBe(0);
			expect(parseJsonDocument(result.stdout)).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		}
	});

	test("recognizes worklog group help and preflights required mutation values", async () => {
		expect(isWorklogsGroupInvocation(["worklogs"])).toBe(true);
		expect(isWorklogsGroupInvocation(["worklogs", "--json"])).toBe(true);
		expect(isWorklogsGroupInvocation(["worklogs", "list", "I"])).toBe(false);
		for (const args of [
			["--json", "worklogs", "add", "--duration", "PT1H"],
			["--json", "worklogs", "edit", "I", "--duration", "PT1H"],
		]) {
			let loads = 0;
			const result = await runMain(args, async () => {
				loads += 1;
			});
			expect(loads).toBe(0);
			expect(result.exitCode).not.toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
		}
	});

	test("preflights worklog comment files safely before env loading", async () => {
		const directory = await mkdtemp("/tmp/tracker-bin-worklogs-");
		try {
			const valid = join(directory, "valid.txt");
			const empty = join(directory, "empty.txt");
			const control = join(directory, "control.txt");
			const invalid = join(directory, "invalid.txt");
			await writeFile(valid, "line\n😀\n", "utf8");
			await writeFile(empty, "", "utf8");
			await writeFile(control, Buffer.from([0x61, 0x00]));
			await writeFile(invalid, Buffer.from([0xc3, 0x28]));
			for (const file of [
				join(directory, "missing.txt"),
				directory,
				invalid,
				control,
			]) {
				let loads = 0;
				let runs = 0;
				const result = await runMain(
					[
						"--json",
						"worklogs",
						"add",
						"I",
						"--start",
						"2024-01-01T00:00:00Z",
						"--duration",
						"PT1H",
						"--comment-file",
						file,
						"--dry-run",
					],
					async () => {
						loads += 1;
					},
					async () => {
						runs += 1;
					},
				);
				expect(result.exitCode).not.toBe(0);
				expect(loads).toBe(0);
				expect(runs).toBe(0);
				expect(JSON.parse(result.stdout)).toMatchObject({
					error: { code: "INVALID_ARGUMENT" },
				});
				expect(result.stdout).not.toContain(directory);
			}
			for (const [file, body] of [
				[valid, "line\n😀\n"],
				[empty, ""],
			] as const) {
				const result = await runMain(
					[
						"--json",
						"worklogs",
						"add",
						"I",
						"--start",
						"2024-01-01T00:00:00Z",
						"--duration",
						"PT1H",
						"--comment-file",
						file,
						"--dry-run",
					],
					async () => {
						throw new Error("dry-run must not load env");
					},
					async (args, streams) => runCli(args, streams),
				);
				expect(result.exitCode).toBe(0);
				expect(JSON.parse(result.stdout).data.body.comment).toBe(body);
			}
			let loads = 0;
			let runs = 0;
			const live = await runMain(
				[
					"--json",
					"worklogs",
					"add",
					"I",
					"--start",
					"2024-01-01T00:00:00Z",
					"--duration",
					"PT1H",
					"--comment-file",
					valid,
				],
				async () => {
					loads += 1;
				},
				async () => {
					runs += 1;
				},
			);
			expect(live.exitCode).toBe(0);
			expect(loads).toBe(1);
			expect(runs).toBe(1);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("preflights live attachment delete and duplicate upload flags before env loading", async () => {
		for (const args of [
			["--json", "attachments", "delete", "I", "A"],
			[
				"--json",
				"attachments",
				"upload-temp",
				"--file=/missing",
				"--file=/missing",
				"--dry-run",
			],
		]) {
			let loads = 0;
			const result = await runMain(args, async () => {
				loads += 1;
			});
			expect(result.exitCode).not.toBe(0);
			expect(loads).toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
		}
	});

	test("preflights command discovery and keeps bare resource help offline", async () => {
		for (const args of [
			["--json", "unknown-command"],
			["--json", "search", "--limit", "bad"],
			["--json", "status", "ISSUE"],
			["--json", "attachments", "list"],
		]) {
			let loads = 0;
			const result = await runMain(
				args,
				async () => {
					loads += 1;
					throw new Error("must not load credentials");
				},
				async (commandArgs, context) => runCli(commandArgs, context),
			);
			expect(result.exitCode).not.toBe(0);
			expect(loads).toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				error: { code: "INVALID_ARGUMENT" },
			});
		}

		for (const args of [
			["--json", "comments"],
			["comments"],
			["--json", "attachments"],
			["attachments"],
		]) {
			let loads = 0;
			const result = await runMain(
				args,
				async () => {
					loads += 1;
					throw new Error("must not load credentials");
				},
				async (commandArgs, context) => runCli(commandArgs, context),
			);
			expect(result.exitCode).toBe(0);
			expect(loads).toBe(0);
			const group = args.includes("comments") ? "comments" : "attachments";
			expect(result.stdout).toContain(`Usage: tracker-cli ${group}`);
			expect(
				result.stdout.match(new RegExp(`Usage: tracker-cli ${group}`, "g")),
			).toHaveLength(1);
		}
	});

	test("complete create dry-runs bypass malformed project configuration", async () => {
		const directory = await mkdtemp("/tmp/tracker-bin-create-");
		try {
			await writeFile(join(directory, ".tracker.json"), "{malformed", "utf8");
			let stdout = "";
			let stderr = "";
			let loads = 0;
			const result = await main(
				["create", "--summary", "S", "--queue", "Q", "--dry-run"],
				async () => {
					loads += 1;
					throw new Error("must not load .env");
				},
				{
					stdout: {
						write: (value) => {
							stdout += String(value);
							return true;
						},
					},
					stderr: {
						write: (value) => {
							stderr += String(value);
							return true;
						},
					},
					config: { cwd: directory, env: {} },
				},
				async (args, context) => runCli(args, context),
			);
			expect(result).toBe(0);
			expect(loads).toBe(0);
			expect(JSON.parse(stdout)).toMatchObject({
				method: "POST",
				body: { summary: "S", queue: "Q" },
			});
			expect(stderr).toBe("");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("generic queue makes a complete create dry-run config-independent", async () => {
		const directory = await mkdtemp("/tmp/tracker-bin-create-generic-");
		try {
			await writeFile(join(directory, ".tracker.json"), "{malformed", "utf8");
			let loads = 0;
			let stdout = "";
			const result = await main(
				[
					"--json",
					"create",
					"--summary",
					"S",
					"--field",
					"queue=GEN",
					"--dry-run",
				],
				async () => {
					loads += 1;
				},
				{
					stdout: {
						write: (value) => {
							stdout += String(value);
							return true;
						},
					},
					stderr: { write: () => true },
					config: { cwd: directory, env: {} },
				},
				async (args, context) => runCli(args, context),
			);
			expect(result).toBe(0);
			expect(loads).toBe(0);
			expect(JSON.parse(stdout)).toMatchObject({
				data: { body: { summary: "S", queue: "GEN" } },
			});
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("preflights live comments delete confirmation before env loading", async () => {
		for (const args of [
			["--json", "comments", "delete"],
			["--json", "comments", "delete", "I"],
			["--json", "comments", "delete", "I", "C"],
		]) {
			let loadCalls = 0;
			const result = await runMain(args, async () => {
				loadCalls += 1;
			});
			expect(result.exitCode).not.toBe(0);
			expect(loadCalls).toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		}

		let helpLoadCalls = 0;
		const help = await runMain(
			["--json", "comments", "delete", "--help"],
			async () => {
				helpLoadCalls += 1;
				throw new Error("help loader must not run");
			},
			async (args, streams) => runCli(args, streams),
		);
		expect(help.exitCode).toBe(0);
		expect(helpLoadCalls).toBe(0);
		expect(help.stdout).toContain(
			"comments delete [options] <issue> <comment-id>",
		);
	});

	test("recognizes only genuine comments mutation dry-runs", async () => {
		expect(
			isCommentsMutationDryRun([
				"comments",
				"add",
				"I",
				"--text",
				"x",
				"--dry-run",
			]),
		).toBe(true);
		expect(
			isCommentsMutationDryRun(["comments", "add", "I", "--text", "--dry-run"]),
		).toBe(false);
		expect(
			isCommentsMutationDryRun(["comments", "add", "I", "--text", "delete"]),
		).toBe(false);
		let loadCalls = 0;
		const runner: CliRunner = async () => {};
		await runMain(
			["comments", "add", "I", "--text", "x", "--dry-run"],
			async () => {
				loadCalls += 1;
			},
			runner,
		);
		expect(loadCalls).toBe(0);
		const malformed = await runMain(
			["comments", "add", "I", "--text", "--dry-run"],
			async () => {
				loadCalls += 1;
			},
			runner,
		);
		expect(malformed.exitCode).not.toBe(0);
		expect(loadCalls).toBe(0);
	});

	test("loads env only for actual update dry-runs", async () => {
		let loadCalls = 0;
		let runnerCalls = 0;
		const loadEnv = async () => {
			loadCalls += 1;
		};
		const runner: CliRunner = async () => {
			runnerCalls += 1;
		};

		const dryRun = await runMain(
			["update", "BTB-1", "--summary", "S", "--dry-run"],
			loadEnv,
			runner,
		);
		expect(dryRun.exitCode).toBe(0);
		expect(loadCalls).toBe(0);

		await runMain(
			["create", "--summary", "update", "--dry-run"],
			loadEnv,
			runner,
		);
		expect(loadCalls).toBe(0);
		await runMain(["update", "BTB-1", "--summary", "S"], loadEnv, runner);
		expect(loadCalls).toBe(1);
		expect(runnerCalls).toBe(3);
	});

	test("skips env loading for genuine help/version but not inline values", async () => {
		for (const args of [
			["--help"],
			["--version"],
			["create", "--help"],
			["issue", "-h"],
		]) {
			let loadCalls = 0;
			let stdout = "";
			let stderr = "";
			const exitCode = await main(
				args,
				async () => {
					loadCalls += 1;
					throw new Error("loader must not run");
				},
				{
					stdout: {
						write: (value) => {
							stdout += String(value);
							return true;
						},
					},
					stderr: {
						write: (value) => {
							stderr += String(value);
							return true;
						},
					},
				},
			);
			expect(exitCode).toBe(0);
			expect(loadCalls).toBe(0);
			expect(stdout.length).toBeGreaterThan(0);
			expect(stderr).toBe("");
		}

		let loadCalls = 0;
		const inline = await runMain(
			["create", "--summary", "--help", "--dry-run"],
			async () => {
				loadCalls += 1;
			},
		);
		expect(inline.exitCode).not.toBe(0);
		expect(loadCalls).toBe(0);
	});

	test("writes one JSON argument error and no human stderr", async () => {
		const result = await runBin(["--json", "issue"]);
		const document = parseJsonDocument(result.stdout);

		expect(result.exitCode).not.toBe(0);
		expect(document).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
		expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(result.stderr).toBe("");
	});

	test("writes one JSON config error without contacting the API", async () => {
		const result = await runBin(["--json", "issue", "BTB-1"], {
			YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
			YANDEX_TRACKER_ORG_ID: "org-1",
			YANDEX_TRACKER_TOKEN: "",
			YANDEX_TRACKER_TOKEN_TYPE: "oauth",
		});
		const document = parseJsonDocument(result.stdout);

		expect(result.exitCode).not.toBe(0);
		expect(document).toEqual({
			schemaVersion: 1,
			ok: false,
			error: {
				code: "CONFIG_ERROR",
				message: "Tracker configuration is invalid",
			},
		});
		expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(result.stderr).toBe("");
	});

	test("maps injected env-load failures to one CONFIG_ERROR envelope", async () => {
		let stdout = "";
		let stderr = "";
		let loadCalls = 0;
		const exitCode = await main(
			["--json"],
			async () => {
				loadCalls += 1;
				throw new Error("token=secret");
			},
			{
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
			} as CommandContext,
		);
		expect(exitCode).not.toBe(0);
		expect(loadCalls).toBe(0);
		expect(JSON.parse(stdout).error).toMatchObject({
			code: "INVALID_ARGUMENT",
			message: expect.stringContaining("command"),
		});
		expect(stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(stderr).toBe("");
	});

	test("writes one INVALID_ARGUMENT envelope when no command is given", async () => {
		const result = await runBin(["--json"]);
		expect(result.exitCode).not.toBe(0);
		expect(JSON.parse(result.stdout).error).toMatchObject({
			code: "INVALID_ARGUMENT",
			message: expect.stringContaining("command"),
		});
		expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(result.stderr).toBe("");
	});

	test("bare root help skips env loading and writes exactly once", async () => {
		let loads = 0;
		const result = await runMain(
			[],
			async () => {
				loads += 1;
				throw new Error("root help must not load env");
			},
			async (args, context) => runCli(args, context),
		);
		expect(result.exitCode).toBe(0);
		expect(loads).toBe(0);
		expect(result.stdout).toContain("Usage: tracker-cli [options] [command]");
		expect(
			result.stdout.match(/Usage: tracker-cli \[options\] \[command\]/g),
		).toHaveLength(1);
		expect(result.stderr).toBe("");
	});

	test("keeps human argument errors on stderr", async () => {
		const result = await runBin(["issue"]);

		expect(result.exitCode).not.toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("missing required argument 'issue-key'");
	});

	test("routes update dry-runs and errors as one document", async () => {
		const dryRun = await runBin(
			["--json", "update", "BTB-1", "--summary", "S", "--dry-run"],
			{
				YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
				YANDEX_TRACKER_ORG_ID: "org-1",
				YANDEX_TRACKER_TOKEN: "token",
			},
		);
		expect(dryRun.exitCode).toBe(0);
		expect(dryRun.stderr).toBe("");
		expect(JSON.parse(dryRun.stdout)).toMatchObject({
			schemaVersion: 1,
			ok: true,
			data: { method: "PATCH", path: "/issues/BTB-1" },
		});

		const invalid = await runBin(["--json", "update", "BTB-1", "--dry-run"], {
			YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
			YANDEX_TRACKER_ORG_ID: "org-1",
			YANDEX_TRACKER_TOKEN: "token",
		});
		expect(invalid.exitCode).not.toBe(0);
		expect(invalid.stderr).toBe("");
		expect(invalid.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(JSON.parse(invalid.stdout)).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
	});

	test("routes create argument errors and dry-runs as one document", async () => {
		const invalid = await runBin(
			[
				"--json",
				"create",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--field",
				"x:=bad",
			],
			{
				YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
				YANDEX_TRACKER_ORG_ID: "org-1",
				YANDEX_TRACKER_TOKEN: "token",
			},
		);
		expect(invalid.exitCode).not.toBe(0);
		expect(invalid.stderr).toBe("");
		expect(invalid.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(JSON.parse(invalid.stdout)).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});

		const dryRun = await runBin(
			["create", "--summary", "S", "--queue", "Q", "--dry-run"],
			{
				YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
				YANDEX_TRACKER_ORG_ID: "org-1",
				YANDEX_TRACKER_TOKEN: "token",
			},
		);
		expect(dryRun.exitCode).toBe(0);
		expect(dryRun.stderr).toBe("");
		expect(JSON.parse(dryRun.stdout)).toEqual({
			method: "POST",
			path: "/issues",
			body: { summary: "S", queue: "Q" },
		});
	});

	test("routes search argument errors as one JSON document", async () => {
		const result = await runBin(["--json", "search", "--fields", "all,key"], {
			YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
			YANDEX_TRACKER_ORG_ID: "org-1",
			YANDEX_TRACKER_TOKEN: "token",
		});
		expect(result.exitCode).not.toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
		expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		expect(result.stderr).toBe("");
	});

	test("routes workflow argument errors without contacting status mutations", async () => {
		for (const args of [
			["--json", "transitions"],
			["--json", "status", "BTB-1"],
			["--json", "status", "BTB-1", "open", "--resolution"],
			["--json", "status", "BTB-1", "open", "--status-map", "not-json"],
		]) {
			const result = await runBin(args, {
				YANDEX_TRACKER_BASE_URL: "http://127.0.0.1:9/v2",
				YANDEX_TRACKER_ORG_ID: "org-1",
				YANDEX_TRACKER_TOKEN: "token",
			});
			expect(result.exitCode).not.toBe(0);
			expect(JSON.parse(result.stdout)).toMatchObject({
				schemaVersion: 1,
				ok: false,
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(result.stdout.match(/"schemaVersion"/g)).toHaveLength(1);
			expect(result.stderr).toBe("");
		}
	});

	test("uses stderr TTY and color flags for human errors", async () => {
		const errorRunner: CliRunner = async () => {
			throw new Error("failure\u001b\u007f\u0080\r\n");
		};
		const validCreate = ["create", "--summary", "S", "--queue", "Q"];
		const auto = await runMainWithTTY(validCreate, errorRunner, true);
		expect(auto.stderr).toContain("\u001b[");
		expect(auto.stderr).toContain("\\u001b");
		expect(auto.stderr).not.toContain("\u0080");
		expect(auto.stderr).not.toContain("\r");

		const forced = await runMainWithTTY(
			["--color", "--format", "pretty", ...validCreate],
			errorRunner,
			false,
		);
		expect(forced.stderr).toContain("\u001b[");

		const never = await runMainWithTTY(
			["--no-color", ...validCreate],
			errorRunner,
			true,
		);
		expect(never.stderr).not.toContain("\u001b[");

		const jsonFormat = await runMainWithTTY(
			["--color", "--format", "json", ...validCreate],
			errorRunner,
			true,
		);
		expect(jsonFormat.stderr).not.toContain("\u001b[");
	});

	test("keeps preflight conflicts uncolored and avoids runner/env work", async () => {
		let loadCalls = 0;
		let runnerCalls = 0;
		let stdout = "";
		const result = await main(
			["--color", "--no-color", "--json", "create"],
			async () => {
				loadCalls += 1;
			},
			{
				stdout: {
					isTTY: true,
					write: (value) => {
						stdout += String(value);
						return true;
					},
				},
				stderr: { isTTY: true, write: () => true },
			},
			async () => {
				runnerCalls += 1;
			},
		);
		expect(result).not.toBe(0);
		expect(stdout).toContain('"code": "INVALID_ARGUMENT"');
		expect(stdout).not.toContain("\u001b[");
		expect(loadCalls).toBe(0);
		expect(runnerCalls).toBe(0);

		for (const args of [
			["--format", "invalid", "create"],
			["--format", "pretty", "--format", "table", "create"],
			["--color", "--color", "create"],
		]) {
			const invalid = await runMainWithTTY(args, async () => undefined, true);
			expect(invalid.exitCode).not.toBe(0);
			expect(invalid.stdout).toBe("");
			expect(invalid.stderr).not.toContain("\u001b[");
		}
	});
});

async function runBin(
	args: string[],
	environment: Record<string, string> = {},
): Promise<CliProcessResult> {
	const processHandle = Bun.spawn([process.execPath, binPath, ...args], {
		env: { ...Bun.env, ...environment },
		stderr: "pipe",
		stdout: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(processHandle.stdout).text(),
		new Response(processHandle.stderr).text(),
		processHandle.exited,
	]);

	return { exitCode, stdout, stderr };
}

async function runMainWithTTY(
	args: string[],
	runner: CliRunner,
	isTTY: boolean,
): Promise<CliProcessResult> {
	return runMain(args, async () => undefined, runner, isTTY);
}

async function runMain(
	args: string[],
	loadEnv: () => Promise<void>,
	runner: CliRunner = async () => undefined,
	isTTY = false,
): Promise<CliProcessResult> {
	let stdout = "";
	let stderr = "";
	const exitCode = await main(
		args,
		loadEnv,
		{
			stdout: {
				isTTY,
				write: (value) => {
					stdout += String(value);
					return true;
				},
			},
			stderr: {
				isTTY,
				write: (value) => {
					stderr += String(value);
					return true;
				},
			},
		},
		runner,
	);
	return { exitCode, stdout, stderr };
}

function parseJsonDocument(stdout: string): Record<string, unknown> {
	const document: unknown = JSON.parse(stdout);

	if (!document || typeof document !== "object" || Array.isArray(document)) {
		throw new Error("CLI output was not a JSON object");
	}

	return document as Record<string, unknown>;
}
