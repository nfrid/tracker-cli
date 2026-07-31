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
