import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadIssueAttachments } from "./download.ts";

const config = {
	baseUrl: "https://tracker.test/v2",
	token: "token",
	authType: "oauth" as const,
	orgId: "org",
};

describe("legacy attachment downloader", () => {
	test("keeps fallback ordering and writes safe bytes without overwrite", async () => {
		const directory = await mkdtemp(join(tmpdir(), "tracker-legacy-"));
		const calls: string[] = [];
		const original = globalThis.fetch;
		try {
			await writeFile(join(directory, "report.txt"), "old");
			globalThis.fetch = (async (input) => {
				const url = String(input);
				calls.push(url);
				if (url.endsWith("/issues/I"))
					return Response.json({
						description: "![report](/ajax/v2/attachments/7/report.txt)",
					});
				if (url.includes("/issues/I/comments")) return Response.json([]);
				return new Response("new", {
					headers: { "content-disposition": "attachment; filename=report.txt" },
				});
			}) as typeof fetch;
			const result = await downloadIssueAttachments("I", {
				config,
				dir: directory,
			});
			expect(result?.files).toHaveLength(1);
			expect(await readFile(join(directory, "report (1).txt"), "utf8")).toBe(
				"new",
			);
			expect(calls[0]).toBe("https://tracker.test/v2/issues/I");
			expect(calls[1]).toContain("/issues/I/comments");
			expect(calls[2]).toBe("https://tracker.test/v2/attachments/7");
		} finally {
			globalThis.fetch = original;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
