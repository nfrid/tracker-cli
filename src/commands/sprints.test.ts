import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import {
	parseSprintsClearArgs,
	parseSprintsListArgs,
	parseSprintsReplaceArgs,
} from "./sprints.ts";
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

describe("sprints CLI", () => {
	test("parses semantic list and mutation arguments", () => {
		expect(
			parseSprintsListArgs(["--board-id", "board/x", "--limit", "2"]),
		).toEqual({
			boardId: "board/x",
			limit: 2,
			json: false,
		});
		expect(
			parseSprintsReplaceArgs(["I/1", "--sprint", "3", "--sprint", "2"])
				.sprintIds,
		).toEqual(["3", "2"]);
		expect(parseSprintsClearArgs(["I", "--dry-run"]).dryRun).toBe(true);
		expect(() =>
			parseSprintsReplaceArgs(["I", "--sprint", "3", "--sprint", "3"]),
		).toThrow();
		expect(() => parseSprintsClearArgs(["I"])).toThrow(/confirm/);
	});

	test("mutation dry-runs do not load env or fetch", async () => {
		const originalFetch = globalThis.fetch;
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		try {
			for (const args of [
				["--json", "sprints", "replace", "I/1", "--sprint", "3", "--dry-run"],
				["sprints", "clear", "I/1", "--dry-run", "--json"],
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
				expect(code).toBe(0);
				expect(loads).toBe(0);
				expect(result.read().stderr).toBe("");
				expect(result.read().stdout).toContain('"ok": true');
			}
			expect(fetches).toBe(0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("live clear requires confirmation before env loading", async () => {
		let loads = 0;
		const result = context();
		const code = await main(
			["--json", "sprints", "clear", "I"],
			async () => {
				loads += 1;
			},
			result.streams,
		);
		expect(code).not.toBe(0);
		expect(loads).toBe(0);
		expect(result.read().stdout.match(/"schemaVersion"/g)).toHaveLength(1);
	});

	test("runs live replacement with exact request", async () => {
		const originalFetch = globalThis.fetch;
		let request: Request | undefined;
		globalThis.fetch = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			request = new Request(String(input), init);
			return Response.json({ key: "I-1" });
		}) as unknown as typeof fetch;
		const result = context();
		result.streams.config = {
			env: {
				YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
				YANDEX_TRACKER_TOKEN: "token",
				YANDEX_TRACKER_ORG_ID: "org",
			},
		};
		try {
			await runCli(
				["--json", "sprints", "replace", "I/1", "--sprint", "3"],
				result.streams,
			);
			expect(request?.method).toBe("PATCH");
			expect(request?.url).toBe("https://tracker.test/v3/issues/I%2F1");
			expect(await request?.text()).toBe('{"sprint":[{"id":"3"}]}');
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("runs all live operations with board positions and exact requests", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ method: string; url: string; body: string }> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				method: request.method,
				url: request.url,
				body: await request.text(),
			});
			if (request.method === "GET" && request.url.includes("/boards/"))
				return Response.json([{ id: 1 }]);
			if (request.method === "GET") return Response.json({ id: 2 });
			return Response.json({ id: 1 });
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		};
		try {
			for (const args of [
				["--board-id", "root", "--json", "sprints", "list"],
				["sprints", "--board-id", "group", "--json", "list"],
				["sprints", "list", "--json", "--board-id", "leaf"],
			]) {
				const result = context();
				result.streams.config = { env };
				await runCli(args, result.streams);
				expect(JSON.parse(result.read().stdout).ok).toBe(true);
			}
			for (const args of [
				["--json", "sprints", "get", "2"],
				["sprints", "--json", "get", "2"],
				["sprints", "get", "2", "--json"],
				["--json", "sprints", "replace", "I/1", "--sprint", "3"],
				["sprints", "clear", "I/1", "--confirm", "--json"],
			]) {
				const result = context();
				result.streams.config = { env };
				await runCli(args, result.streams);
				expect(JSON.parse(result.read().stdout).ok).toBe(true);
			}
			expect(calls.slice(0, 3).map((call) => call.url)).toEqual([
				"https://tracker.test/v3/boards/root/sprints",
				"https://tracker.test/v3/boards/group/sprints",
				"https://tracker.test/v3/boards/leaf/sprints",
			]);
			expect(calls.map((call) => call.method)).toEqual([
				"GET",
				"GET",
				"GET",
				"GET",
				"GET",
				"GET",
				"PATCH",
				"PATCH",
			]);
			expect(calls[6]?.body).toBe('{"sprint":[{"id":"3"}]}');
			expect(calls[7]?.body).toBe('{"sprint":[]}');
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("keeps board precedence and rejects context accessors before reading them", async () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-sprints-"),
		);
		try {
			const nested = join(root, "nested");
			mkdirSync(nested);
			writeFileSync(join(root, ".tracker.json"), '{"boardId":1}');
			const seen: string[] = [];
			const originalFetch = globalThis.fetch;
			globalThis.fetch = (async (input, init) => {
				seen.push(new Request(String(input), init).url);
				return Response.json([{ id: 1 }]);
			}) as typeof fetch;
			try {
				const projectOnly = context();
				projectOnly.streams.config = { cwd: nested, env: envForTests() };
				await runCli(["sprints", "list"], projectOnly.streams);
				const environment = context();
				environment.streams.config = {
					cwd: nested,
					env: { ...envForTests(), YANDEX_TRACKER_BOARD_ID: "2" },
				};
				await runCli(["sprints", "list"], environment.streams);
				const explicit = context();
				explicit.streams.config = {
					cwd: nested,
					env: { ...envForTests(), YANDEX_TRACKER_BOARD_ID: "2" },
				};
				await runCli(["--board-id", "3", "sprints", "list"], explicit.streams);
				expect(seen).toEqual([
					"https://tracker.test/v3/boards/1/sprints",
					"https://tracker.test/v3/boards/2/sprints",
					"https://tracker.test/v3/boards/3/sprints",
				]);
				class ConfigHolder {
					env = { ...envForTests(), YANDEX_TRACKER_BOARD_ID: "4" };
				}
				const classContext = context();
				classContext.streams.config = new ConfigHolder() as never;
				await runCli(["sprints", "list"], classContext.streams);
				expect(seen.at(-1)).toBe("https://tracker.test/v3/boards/4/sprints");
			} finally {
				globalThis.fetch = originalFetch;
			}
			const missingRoot = mkdtempSync(
				join(process.env.TMPDIR ?? "/tmp", "tracker-sprints-missing-"),
			);
			try {
				const missing = context();
				missing.streams.config = {
					cwd: missingRoot,
					env: envForTests(),
				};
				await expect(
					runCli(["--json", "sprints", "list"], missing.streams),
				).rejects.toMatchObject({ code: "CONFIG_ERROR" });
			} finally {
				rmSync(missingRoot, { recursive: true, force: true });
			}
			let reads = 0;
			const bad = context();
			Object.defineProperty(bad.streams, "config", {
				get: () => {
					reads += 1;
					throw new Error("read");
				},
			});
			await expect(
				runCli(["--json", "sprints", "get", "2"], bad.streams),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
			expect(reads).toBe(0);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("maps live 422 and 500 errors to one redacted JSON document", async () => {
		const originalFetch = globalThis.fetch;
		for (const status of [422, 500]) {
			globalThis.fetch = (async () =>
				new Response("token and request secret", {
					status,
				})) as unknown as typeof fetch;
			const result = context();
			result.streams.config = { env: envForTests() };
			await expect(
				runCli(
					["--json", "sprints", "replace", "I", "--sprint", "1"],
					result.streams,
				),
			).rejects.toBeDefined();
			expect(result.read().stdout.match(/"schemaVersion"/g)).toHaveLength(1);
			expect(result.read().stdout).not.toContain("request secret");
			expect(result.read().stdout).not.toContain("token");
		}
		globalThis.fetch = originalFetch;
	});

	test("preflight and help bypass env safely", async () => {
		for (const args of [
			["--json", "sprints", "replace", "I", "--sprint", "--dry-run"],
			["--json", "sprints", "list", "--limit", "1001"],
			["--json", "sprints", "list", "--board-id", "a", "--board-id", "b"],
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
			expect(result.read().stdout.match(/"schemaVersion"/g)).toHaveLength(1);
		}
		for (const args of [
			["--json", "sprints"],
			["--json", "--version"],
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
		}
	});
});

function envForTests() {
	return {
		YANDEX_TRACKER_BASE_URL: "https://tracker.test/v2",
		YANDEX_TRACKER_TOKEN: "token",
		YANDEX_TRACKER_ORG_ID: "org",
	};
}
