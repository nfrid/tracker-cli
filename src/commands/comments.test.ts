import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "../cli.ts";
import {
	buildAddCommentRequest,
	buildDeleteCommentRequest,
	buildEditCommentRequest,
	buildListCommentsRequest,
} from "../comments/requests.ts";
import { parseCommentsAddArgs } from "./comments.ts";

function output() {
	let stdout = "";
	let stderr = "";
	return {
		context: {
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
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}

describe("comments command", () => {
	test("builds exact encoded requests and preserves text", () => {
		expect(
			buildListCommentsRequest("ISSUE/1", {
				expand: "html",
				perPage: 50,
				id: "comment/1",
			}),
		).toEqual({
			method: "GET",
			path: "/issues/ISSUE%2F1/comments",
			query: { expand: "html", perPage: 50, id: "comment/1" },
		});
		expect(
			buildAddCommentRequest("I", {
				text: " leading\ntrailing ",
				attachmentIds: ["a"],
				markupType: "markdown",
				notifyFollowers: true,
			}),
		).toEqual({
			method: "POST",
			path: "/issues/I/comments",
			query: { isAddToFollowers: true },
			body: {
				text: " leading\ntrailing ",
				attachmentIds: ["a"],
				markupType: "markdown",
			},
		});
		expect(buildEditCommentRequest("I/1", "C/1", { text: "x" })).toEqual({
			method: "PATCH",
			path: "/issues/I%2F1/comments/C%2F1",
			body: { text: "x" },
		});
		expect(buildDeleteCommentRequest("I/1", "C/1")).toEqual({
			method: "DELETE",
			path: "/issues/I%2F1/comments/C%2F1",
		});
	});

	test("rejects unsafe and ambiguous builder inputs", () => {
		expect(() => buildAddCommentRequest("I", { text: "" })).toThrow();
		expect(() =>
			buildAddCommentRequest("I", { text: "x", attachmentIds: ["a", "a"] }),
		).toThrow(/unique/);
		expect(() =>
			buildAddCommentRequest("I", {
				text: "x",
				attachmentIds: ["bad\nvalue"],
			}),
		).toThrow(/control/);
		expect(() =>
			buildAddCommentRequest("I", Object.create({ text: "x" })),
		).toThrow(/plain object/);
	});

	test("parses exact text-file input and rejects duplicate text options", () => {
		const directory = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "comments-"),
		);
		const path = join(directory, "text.txt");
		writeFileSync(path, "\u0000 bytes \n", "utf8");
		try {
			expect(parseCommentsAddArgs(["I", "--text-file", path]).input.text).toBe(
				"\u0000 bytes \n",
			);
			expect(() =>
				parseCommentsAddArgs(["I", "--text", "a", "--text", "b"]),
			).toThrow(/only once/);
			expect(() =>
				parseCommentsAddArgs(["I", "--text", "a", "--text-file", path]),
			).toThrow(/cannot be used/);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("validates delete confirmation before configuration", async () => {
		const result = output();
		await expect(
			runCli(["--json", "comments", "delete", "I", "C"], result.context),
		).rejects.toThrow();
		expect(JSON.parse(result.stdout())).toMatchObject({
			ok: false,
			error: { code: "INVALID_ARGUMENT" },
		});
	});

	test("runs live operations with injected config and mocked fetch", async () => {
		const originalFetch = globalThis.fetch;
		const calls: Array<{ url: string; method: string }> = [];
		globalThis.fetch = (async (
			input: string | URL | Request,
			init: RequestInit | undefined,
		) => {
			calls.push({ url: String(input), method: String(init?.method) });
			if (init?.method === "GET") {
				return new Response(JSON.stringify([{ id: "C", text: "listed" }]), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			if (init?.method === "DELETE") return new Response(null, { status: 204 });
			return new Response(JSON.stringify({ id: "C", text: "saved" }), {
				status: init?.method === "POST" ? 201 : 200,
				headers: { "content-type": "application/json" },
			});
		}) as unknown as typeof fetch;
		const config = {
			env: {
				YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
				YANDEX_TRACKER_TOKEN: "test-token",
				YANDEX_TRACKER_ORG_ID: "org-1",
			},
		};
		try {
			for (const args of [
				["--json", "comments", "add", "I", "--text=x", "--no-notify-followers"],
				["comments", "--json", "edit", "I", "C", "--text=x"],
				["comments", "delete", "--json", "I", "C", "--confirm"],
				["comments", "list", "I", "--json", "--limit=1"],
			]) {
				const result = output();
				await runCli(args, { ...result.context, config });
				expect(result.stdout()).toContain('"ok": true');
			}
			expect(calls.map((call) => call.method)).toEqual([
				"POST",
				"PATCH",
				"DELETE",
				"GET",
			]);
			expect(calls.slice(0, 3).map((call) => call.url)).toEqual([
				"https://tracker.example/v3/issues/I/comments?isAddToFollowers=false",
				"https://tracker.example/v3/issues/I/comments/C",
				"https://tracker.example/v3/issues/I/comments/C",
			]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("supports nested JSON and dry-run positions without a client", async () => {
		for (const args of [
			["--json", "comments", "add", "I", "--text", "x", "--dry-run"],
			["comments", "--json", "add", "I", "--text", "x", "--dry-run"],
			["comments", "add", "--json", "I", "--text", "x", "--dry-run"],
			[
				"comments",
				"add",
				"--json",
				"I",
				"--text=x",
				"--no-notify-followers",
				"--dry-run",
			],
		]) {
			const result = output();
			await runCli(args, result.context);
			expect(JSON.parse(result.stdout())).toMatchObject({
				ok: true,
				data: { method: "POST", path: "/issues/I/comments" },
			});
		}
	});
});
