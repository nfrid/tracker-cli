import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import {
	parseChecklistDeleteArgs,
	parseChecklistMutationArgs,
	validateChecklistCliArgs,
} from "./checklist.ts";
import type { CommandContext } from "./types.ts";

function context(config?: CommandContext["config"]) {
	let stdout = "";
	let stderr = "";
	const streams: CommandContext = {
		config,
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

describe("checklist CLI", () => {
	test("parses exact mutation fields and rejects conflicts before config", () => {
		expect(
			parseChecklistMutationArgs(["Q-1", "--text", "A", "--unchecked"], "add")
				.input,
		).toEqual({ text: "A", checked: false });
		expect(
			parseChecklistMutationArgs(["Q-1", "item", "--checked"], "edit").input,
		).toEqual({ checked: true });
		expect(
			parseChecklistMutationArgs(["Q-1", "--text=--looks-like-option"], "add")
				.input,
		).toEqual({ text: "--looks-like-option" });
		expect(() =>
			parseChecklistMutationArgs(
				["Q-1", "--text", "A", "--text-file", "x"],
				"add",
			),
		).toThrow(/together/);
		expect(() =>
			parseChecklistMutationArgs(["Q-1", "--checked", "--unchecked"], "add"),
		).toThrow(/exclusive/);
		expect(() => parseChecklistDeleteArgs(["Q-1", "item"])).toThrow(/confirm/);
		expect(() =>
			validateChecklistCliArgs(["checklist", "delete", "Q-1", "item"]),
		).toThrow(/confirm/);
	});

	test("all mutation dry-runs and edit plan avoid environment and network", async () => {
		for (const args of [
			["--json", "checklist", "add", "Q/1", "--text", "A", "--dry-run"],
			[
				"checklist",
				"edit",
				"Q/1",
				"item/1",
				"--checked",
				"--dry-run",
				"--json",
			],
			["checklist", "delete", "Q/1", "item/1", "--dry-run"],
			["checklist", "clear", "Q/1", "--dry-run"],
		]) {
			let loads = 0;
			const result = context();
			const code = await main(
				args,
				async () => {
					loads += 1;
					throw new Error("must not load");
				},
				result.streams,
				runCli,
			);
			expect(code).toBe(0);
			expect(loads).toBe(0);
			expect(result.read().stderr).toBe("");
			expect(result.read().stdout).toContain(
				args.includes("--json") ? '"ok": true' : "checklistItems",
			);
		}
	});

	test("runs the live five-operation matrix with exact order and output", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ method: string; url: string; body?: string }> = [];
		globalThis.fetch = (async (input, init) => {
			const request = new Request(String(input), init);
			calls.push({
				method: request.method,
				url: request.url,
				body: init?.body === undefined ? undefined : String(init.body),
			});
			if (request.method === "GET")
				return Response.json([
					{
						id: "a",
						text: "A",
						textHtml: "<p>A</p>",
						checked: false,
						unknown: { keep: true },
					},
				]);
			return Response.json({ id: 1, key: "Q-1" });
		}) as typeof fetch;
		const env = {
			YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
			YANDEX_TRACKER_TOKEN: "token-secret",
			YANDEX_TRACKER_ORG_ID: "org",
			YANDEX_TRACKER_STATUS_MAP: '{"review":"Ready"}',
		};
		try {
			const outputs: string[] = [];
			for (const args of [
				["--json", "checklist", "list", "Q/1"],
				["checklist", "--json", "add", "Q/1", "--text", "A"],
				["checklist", "edit", "Q/1", "a", "--checked", "--json"],
				["checklist", "delete", "Q/1", "a", "--confirm", "--json"],
				["checklist", "clear", "Q/1", "--confirm", "--json"],
			]) {
				const result = context({ env });
				const code = await main(args, async () => {}, result.streams, runCli);
				expect(code).toBe(0);
				expect(result.read().stderr).toBe("");
				expect(result.read().stdout).toContain('"ok": true');
				outputs.push(result.read().stdout);
			}
			const listed = JSON.parse(outputs[0] ?? "null");
			expect(listed.data[0]).toEqual({
				id: "a",
				text: "A",
				checked: false,
				unknown: { keep: true },
			});
			expect(calls.map((call) => [call.method, call.url])).toEqual([
				["GET", "https://tracker.example/v3/issues/Q%2F1/checklistItems"],
				["POST", "https://tracker.example/v3/issues/Q%2F1/checklistItems"],
				["GET", "https://tracker.example/v3/issues/Q%2F1/checklistItems"],
				["PATCH", "https://tracker.example/v3/issues/Q%2F1/checklistItems/a"],
				["DELETE", "https://tracker.example/v3/issues/Q%2F1/checklistItems/a"],
				["DELETE", "https://tracker.example/v3/issues/Q%2F1/checklistItems"],
			]);
			expect(calls[1]?.body).toBe('{"text":"A"}');
			expect(JSON.parse(calls[3]?.body ?? "null")).toEqual([
				{
					id: "a",
					text: "A",
					textHtml: "<p>A</p>",
					checked: true,
					unknown: { keep: true },
				},
			]);
			globalThis.fetch = (async () =>
				Response.json([
					{
						id: "a",
						text: "A",
						textHtml: "<p>A</p>",
						checked: false,
						unknown: { keep: true },
					},
				])) as unknown as typeof fetch;
			for (const args of [
				["--format", "json", "checklist", "list", "Q"],
				["checklist", "--format", "json", "list", "Q"],
				["checklist", "list", "Q", "--format", "json"],
			]) {
				const result = context({ env });
				const code = await main(args, async () => {}, result.streams, runCli);
				expect(code).toBe(0);
				expect(result.read().stderr).toBe("");
				expect(JSON.parse(result.read().stdout)[0]).toEqual({
					id: "a",
					text: "A",
					checked: false,
					unknown: { keep: true },
				});
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("preflight runs before environment and bare group help skips it", async () => {
		let loads = 0;
		const bad = context();
		const badCode = await main(
			["checklist", "delete", "Q", "item"],
			async () => {
				loads += 1;
			},
			bad.streams,
			runCli,
		);
		expect(badCode).toBe(1);
		expect(loads).toBe(0);
		expect(bad.read().stderr).toContain("confirm");
		const help = context();
		const helpCode = await main(
			["--json", "checklist"],
			async () => {
				loads += 1;
			},
			help.streams,
			runCli,
		);
		expect(helpCode).toBe(0);
		expect(loads).toBe(0);
		expect(help.read().stdout).toContain("List and manage v3 issue checklist");
		validateChecklistCliArgs(["checklist", "edit", "Q", "id", "--checked"]);
	});

	test("keeps direct confirmation and semantic/file preflight before config", async () => {
		let fetches = 0;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			fetches += 1;
			throw new Error("network");
		}) as unknown as typeof fetch;
		try {
			await expect(
				runCli(["checklist", "clear", "Q"], context().streams),
			).rejects.toThrow(/confirm/);
			await expect(
				runCli(["checklist", "delete", "Q", "a"], context().streams),
			).rejects.toThrow(/confirm/);
			expect(fetches).toBe(0);
			expect(() =>
				parseChecklistMutationArgs(
					["Q", "--text", "--looks-like-option"],
					"add",
				),
			).toThrow(/Missing value/);
			let loads = 0;
			const semantic = context();
			const code = await main(
				[
					"checklist",
					"--format",
					"table",
					"add",
					"Q",
					"--text=ok",
					"--deadline-type",
					"date",
				],
				async () => {
					loads += 1;
				},
				semantic.streams,
				runCli,
			);
			expect(code).toBe(1);
			expect(loads).toBe(0);
			const directory = mkdtempSync(`${tmpdir()}/checklist-test-`);
			try {
				const invalidPath = `${directory}/invalid.txt`;
				writeFileSync(invalidPath, Buffer.from([0xff, 0xfe]));
				const fileResult = context();
				const fileCode = await main(
					[
						"--json",
						"checklist",
						"add",
						"Q",
						"--text-file",
						invalidPath,
						"--dry-run",
					],
					async () => {
						loads += 1;
					},
					fileResult.streams,
					runCli,
				);
				expect(fileCode).toBe(1);
				expect(loads).toBe(0);
				expect(fileResult.read().stdout).toContain(
					"Unable to read checklist text file.",
				);
				expect(fileResult.read().stdout).not.toContain(invalidPath);
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("reports one redacted JSON mutation error and keeps edit dry-run offline", async () => {
		const originalFetch = globalThis.fetch;
		let fetches = 0;
		globalThis.fetch = (async () => {
			fetches += 1;
			return new Response(
				JSON.stringify({ token: "token-secret", body: "private-body" }),
				{ status: 422 },
			);
		}) as unknown as typeof fetch;
		try {
			const result = context({
				env: {
					YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
					YANDEX_TRACKER_TOKEN: "token-secret",
					YANDEX_TRACKER_ORG_ID: "org",
				},
			});
			const code = await main(
				["checklist", "add", "Q", "--text", "A", "--json"],
				async () => {},
				result.streams,
				runCli,
			);
			expect(code).toBe(1);
			expect(result.read().stderr).toBe("");
			expect(result.read().stdout.match(/schemaVersion/g)?.length).toBe(1);
			expect(result.read().stdout).not.toContain("private-body");
			expect(result.read().stdout).not.toContain("token-secret");
			const dry = context();
			const dryCode = await main(
				["checklist", "edit", "Q", "a", "--checked", "--dry-run", "--json"],
				async () => {
					throw new Error("env");
				},
				dry.streams,
				runCli,
			);
			expect(dryCode).toBe(0);
			expect(fetches).toBe(1);
			expect(dry.read().stdout).toContain("preserveUnknownFields");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
