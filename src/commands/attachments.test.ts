import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../bin.ts";
import { runCli } from "../cli.ts";
import type { CommandContext } from "./types.ts";

function output(): {
	context: CommandContext;
	stdout: () => string;
	stderr: () => string;
} {
	let out = "";
	let err = "";
	return {
		context: {
			stdout: {
				write: (value) => {
					out += String(value);
					return true;
				},
			},
			stderr: {
				write: (value) => {
					err += String(value);
					return true;
				},
			},
		},
		stdout: () => out,
		stderr: () => err,
	};
}

describe("attachments command safety", () => {
	test("bare group is help and duplicate options preflight", async () => {
		const help = output();
		await runCli(["attachments"], help.context);
		expect(help.stdout()).toContain("Commands:");
		const duplicate = output();
		await expect(
			runCli(
				["attachments", "list", "I", "--limit", "1", "--limit", "2"],
				duplicate.context,
			),
		).rejects.toThrow("--limit may be supplied only once");
	});

	test("help and version bypass attachment validation and env loading", async () => {
		for (const args of [
			["attachments", "--filename=../bad", "--help"],
			["attachments", "--dir", "--dir", "x", "--help"],
			["attachments", "upload", "I", "--file=/missing", "--help"],
			[
				"attachments",
				"upload-temp",
				"--file=/missing",
				"--filename=../bad",
				"--version",
			],
		]) {
			const result = output();
			let loads = 0;
			const exit = await main(
				args,
				async () => {
					loads += 1;
					throw new Error("must not load");
				},
				result.context,
			);
			expect(exit).toBe(0);
			expect(loads).toBe(0);
		}
	});

	test("upload dry-run stats only, skips env, and omits optional query", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-attachments-command-"),
		);
		try {
			const path = join(directory, "emoji-😀.txt");
			await writeFile(path, "bytes");
			const result = output();
			let loads = 0;
			const exit = await main(
				["--json", "attachments", "upload-temp", "--file", path, "--dry-run"],
				async () => {
					loads += 1;
				},
				result.context,
				async (args, streams) => runCli(args, streams),
			);
			expect(exit).toBe(0);
			expect(loads).toBe(0);
			const data = JSON.parse(result.stdout()).data;
			expect(data.query).toBeUndefined();
			expect(data.multipart.name).toBe("emoji-😀.txt");
			expect(data.multipart.type).toBe("text/plain;charset=utf-8");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("invalid explicit filename is rejected before env and stat", async () => {
		const result = output();
		let loads = 0;
		const exit = await main(
			[
				"attachments",
				"upload-temp",
				"--file=/missing",
				"--filename=../bad",
				"--dry-run",
			],
			async () => {
				loads += 1;
			},
			result.context,
			async () => undefined,
		);
		expect(exit).not.toBe(0);
		expect(loads).toBe(0);
		expect(result.stderr()).toContain("unsafe");
	});
});
