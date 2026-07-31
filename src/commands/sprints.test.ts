import { describe, expect, test } from "bun:test";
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
});
