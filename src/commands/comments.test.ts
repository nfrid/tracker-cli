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
		let getterCalls = 0;
		const throwingText: Record<string, unknown> = {};
		Object.defineProperty(throwingText, "text", {
			get() {
				getterCalls += 1;
				throw new Error("must not read");
			},
			enumerable: true,
		});
		expect(() => buildAddCommentRequest("I", throwingText as never)).toThrow(
			/data property/,
		);
		expect(getterCalls).toBe(0);

		const unknown = { text: "x", secret: "do-not-leak" };
		let unknownError: unknown;
		try {
			buildAddCommentRequest("I", unknown as never);
		} catch (error) {
			unknownError = error;
		}
		expect(String(unknownError)).toContain("secret");
		expect(String(unknownError)).not.toContain("do-not-leak");
		expect(() =>
			buildListCommentsRequest("I", { secret: "x" } as never),
		).toThrow(/secret/);
		expect(() =>
			buildAddCommentRequest("I", { text: "x" }, { secret: "x" } as never),
		).toThrow(/secret/);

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
			buildAddCommentRequest("I", { text: "x", attachmentIds: new Array(1) }),
		).toThrow(/dense/);
		const accessorIds = ["a"];
		Object.defineProperty(accessorIds, "0", {
			get() {
				getterCalls += 1;
				throw new Error("must not read");
			},
			enumerable: true,
		});
		expect(() =>
			buildAddCommentRequest("I", {
				text: "x",
				attachmentIds: accessorIds,
			}),
		).toThrow(/accessor/);
		expect(getterCalls).toBe(0);
		const customIterator = ["a"];
		Object.defineProperty(customIterator, Symbol.iterator, {
			value: () => ["leak"][Symbol.iterator](),
		});
		expect(() =>
			buildAddCommentRequest("I", {
				text: "x",
				attachmentIds: customIterator,
			}),
		).toThrow(/iterator/);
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

	test("rejects malformed CLI mutations before fetch with one safe JSON error", async () => {
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls += 1;
			throw new Error("fetch must not run");
		}) as unknown as typeof fetch;
		const cases = [
			["--json", "comments", "list", "I", "--limit=0"],
			["comments", "--json", "list", "I", "--expand=bad"],
			["comments", "list", "I", "--json", "--id=bad\nvalue"],
			["--json", "comments", "list", "\n"],
			["--json", "comments", "edit", "I", "\n", "--text=x", "--dry-run"],
			[
				"--json",
				"comments",
				"add",
				"I",
				"--text=x",
				"--attachment-id=a",
				"--attachment-id=a",
				"--dry-run",
			],
			[
				"--json",
				"comments",
				"add",
				"I",
				"--text=x",
				"--notify-followers",
				"--notify-followers",
			],
			["--json", "comments", "add", "I", "--text=a", "--text=b"],
			["--json", "comments", "add", "I", "--text=x", "--dry-run", "--dry-run"],
			["--json", "comments", "delete", "I", "C", "--confirm", "--confirm"],
			["--json", "comments", "add", "I", "--text="],
			["--json", "comments", "add", "I", "--wat", "x"],
		];
		try {
			for (const args of cases) {
				const result = output();
				await expect(runCli(args, result.context)).rejects.toThrow();
				expect(result.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
				expect(result.stderr()).toBe("");
				expect(result.stdout()).not.toContain("test-token");
				expect(result.stdout()).not.toContain("do-not-leak");
			}
		} finally {
			globalThis.fetch = originalFetch;
		}
		expect(fetchCalls).toBe(0);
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

	test("preserves legacy issue comments field behavior", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(JSON.stringify([]), {
				status: 200,
				headers: { "content-type": "application/json" },
			})) as unknown as typeof fetch;
		const result = output();
		try {
			await runCli(["--json", "issue", "I", "--fields", "comments"], {
				...result.context,
				config: {
					env: {
						YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
						YANDEX_TRACKER_TOKEN: "token",
						YANDEX_TRACKER_ORG_ID: "org-1",
					},
				},
			});
		} finally {
			globalThis.fetch = originalFetch;
		}
		expect(JSON.parse(result.stdout())).toMatchObject({
			ok: true,
			data: { comments: [] },
		});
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
		for (const [args, method, path] of [
			[
				["--json", "comments", "edit", "I", "C", "--text=x", "--dry-run"],
				"PATCH",
				"/issues/I/comments/C",
			],
			[
				["comments", "--json", "delete", "I", "C", "--dry-run"],
				"DELETE",
				"/issues/I/comments/C",
			],
		] as const) {
			const result = output();
			await runCli([...args], result.context);
			expect(JSON.parse(result.stdout())).toMatchObject({
				ok: true,
				data: { method, path },
			});
		}
	});
});
