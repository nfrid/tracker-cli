import { describe, expect, test } from "bun:test";
import {
	lstat,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	normalizeAttachmentFilename,
	readContentDispositionFilename,
	sanitizeFilename,
} from "./filenames.ts";
import {
	makeAttachmentDirectory,
	writeAll,
	writeAttachmentResponse,
} from "./files.ts";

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
		expect(
			readContentDispositionFilename(
				new Headers({
					"content-disposition":
						'attachment; filename="semi; \\"quoted\\".txt"',
				}),
			),
		).toBe('semi; "quoted".txt');
		expect(
			readContentDispositionFilename(
				new Headers({
					"content-disposition":
						'attachment; filename="unterminated; filename=fallback.txt',
				}),
			),
		).toBeUndefined();
		expect(sanitizeFilename('CON<bad>|?*:".txt')).toBe("CON_bad______.txt");
		expect(sanitizeFilename("😀".repeat(100)).length).toBe(120);
		expect(
			new TextEncoder().encode(sanitizeFilename("😀".repeat(100))).byteLength,
		).toBe(240);
		expect(() => normalizeAttachmentFilename("😀".repeat(61))).toThrow();
		expect(() => normalizeAttachmentFilename("\ud800")).toThrow();
		expect(() => normalizeAttachmentFilename("\udc00")).toThrow();
		expect(sanitizeFilename("\ud800x\udc00")).toBe("_x_");
	});

	test("cleans stream failures and protects symlink targets", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-attachment-stream-"),
		);
		const outside = join(directory, "outside.txt");
		try {
			await writeFile(outside, "safe");
			await symlink(outside, join(directory, "target.txt"));
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("partial"));
					controller.error(new Error("stream"));
				},
			});
			await expect(
				writeAttachmentResponse(new Response(stream), directory, "failed.txt"),
			).rejects.toThrow("could not be written");
			expect(await readFile(outside, "utf8")).toBe("safe");
			expect(
				(await readdir(directory)).filter((name) => name.includes("failed"))
					.length,
			).toBe(0);
			await writeAttachmentResponse(
				new Response("new"),
				directory,
				"target.txt",
			);
			expect(await readFile(outside, "utf8")).toBe("safe");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("rejects unusable output paths", async () => {
		const directory = await mkdtemp(
			join(tmpdir(), "tracker-attachment-unusable-"),
		);
		const file = join(directory, "file");
		try {
			await writeFile(file, "not-dir");
			await expect(makeAttachmentDirectory(file)).rejects.toThrow("not usable");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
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
