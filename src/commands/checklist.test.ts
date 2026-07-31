import { describe, expect, test } from "bun:test";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import {
	parseChecklistDeleteArgs,
	parseChecklistMutationArgs,
	validateChecklistCliArgs,
} from "./checklist.ts";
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

describe("checklist CLI", () => {
	test("parses exact mutation fields and rejects conflicts before config", () => {
		expect(
			parseChecklistMutationArgs(["Q-1", "--text", "A", "--unchecked"], "add")
				.input,
		).toEqual({ text: "A", checked: false });
		expect(
			parseChecklistMutationArgs(["Q-1", "item", "--checked"], "edit").input,
		).toEqual({ checked: true });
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
});
