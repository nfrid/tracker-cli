import { describe, expect, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	readContentDispositionFilename,
	sanitizeFilename,
} from "./filenames.ts";
import { writeAll, writeAttachmentResponse } from "./files.ts";

describe("attachment filename and filesystem safety", () => {
	test("loops short writes and rejects zero writes", async () => {
		const chunks: number[] = [];
		let calls = 0;
		await writeAll(
			{
				write(data) {
					calls += 1;
					const amount = Math.min(2, data.byteLength);
					chunks.push(amount);
					return { bytesWritten: amount };
				},
			},
			new Uint8Array([1, 2, 3, 4, 5]),
		);
		expect(calls).toBe(3);
		expect(chunks).toEqual([2, 2, 1]);
		await expect(
			writeAll({ write: () => ({ bytesWritten: 0 }) }, new Uint8Array([1])),
		).rejects.toThrow();
	});
	test("falls back safely for malformed content disposition and sanitizes traversal", () => {
		expect(
			readContentDispositionFilename(
				new Headers({
					"content-disposition":
						"attachment; filename*=UTF-8''%ZZ; filename=fallback.txt",
				}),
			),
		).toBe("fallback.txt");
		expect(sanitizeFilename("../../.hidden/CON\u0000.txt ")).toBe(
			"_._.._.hidden_CON_.txt",
		);
	});

	test("streams without overwrite and uses deterministic collisions", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-attachment-files-"),
		);
		try {
			await writeFile(join(directory, "report.txt"), "old");
			const first = await writeAttachmentResponse(
				new Response("one", { headers: { "content-type": "text/plain" } }),
				directory,
				"report.txt",
			);
			const second = await writeAttachmentResponse(
				new Response("two", {
					headers: { "content-disposition": "attachment; filename=report.txt" },
				}),
				directory,
				"report.txt",
			);
			expect(first.path.endsWith("report (1).txt")).toBe(true);
			expect(second.path.endsWith("report (2).txt")).toBe(true);
			expect(await readFile(join(directory, "report.txt"), "utf8")).toBe("old");
			expect(await readFile(first.path, "utf8")).toBe("one");
			expect(await readFile(second.path, "utf8")).toBe("two");
			expect((await lstat(join(directory, "report.txt"))).isFile()).toBe(true);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});
