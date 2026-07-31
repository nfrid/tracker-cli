import { afterEach, describe, expect, test } from "bun:test";
import { runCli } from "../cli.ts";
import type { CommandContext } from "../commands/types.ts";

const originalFetch = globalThis.fetch;

const env = {
	YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
	YANDEX_TRACKER_TOKEN: "test-token",
	YANDEX_TRACKER_ORG_ID: "org-1",
};

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("Phase 8 CLI format selection", () => {
	test("selects pretty objects and table arrays only for TTY auto output", async () => {
		const objectOutput = createOutput(true);
		await runCli(
			["create", "--summary", "S", "--queue", "Q", "--dry-run"],
			objectOutput.context,
		);
		expect(objectOutput.stdout()).toContain("body\u001b[22m:");
		expect(objectOutput.stdout()).toContain("\u001b[");

		globalThis.fetch = mockFetch() as typeof fetch;
		const arrayOutput = createOutput(true);
		await runCli(["search", "--queue", "Q"], {
			...arrayOutput.context,
			config: { env },
		});
		expect(arrayOutput.stdout()).toBe("\u001b[1mkey\u001b[22m\nBTB-1\n");

		globalThis.fetch = mockFetch() as typeof fetch;
		const rawOutput = createOutput(false);
		await runCli(["search", "--queue", "Q"], {
			...rawOutput.context,
			config: { env },
		});
		expect(rawOutput.stdout()).toBe('[\n  {\n    "key": "BTB-1"\n  }\n]\n');
	});

	test("consumes explicit format options before, after, and inside config", async () => {
		for (const args of [
			[
				"--format",
				"pretty",
				"create",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
			[
				"create",
				"--format",
				"table",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
		]) {
			const output = createOutput(false);
			await runCli(args, output.context);
			expect(output.stdout()).not.toContain('"method"');
			expect(output.stdout()).toContain("method");
		}
		for (const args of [
			["--format", "pretty", "config", "show"],
			["config", "--format", "pretty", "show"],
			["config", "show", "--format", "pretty"],
		]) {
			const output = createOutput(false);
			await runCli(args, { ...output.context, config: { env } });
			expect(output.stdout()).toContain("config:");
			expect(output.stdout()).not.toContain("schemaVersion");
		}
	});

	test("routes representative command outputs through the central formatter", async () => {
		globalThis.fetch = mockFetch() as typeof fetch;
		const issue = createOutput(false);
		await runCli(["--format", "pretty", "issue", "BTB-1", "--raw"], {
			...issue.context,
			config: { env },
		});
		expect(issue.stdout()).toContain('summary: "Summary"');

		globalThis.fetch = mockFetch() as typeof fetch;
		const attachments = createOutput(false);
		await runCli(["attachments", "BTB-1"], {
			...attachments.context,
			config: { env },
		});
		expect(attachments.stdout()).toBe("No attachment links found.\n");

		globalThis.fetch = mockFetch() as typeof fetch;
		const explicitAttachments = createOutput(false);
		await runCli(["attachments", "--format", "pretty", "BTB-1"], {
			...explicitAttachments.context,
			config: { env },
		});
		expect(explicitAttachments.stdout()).toBe("null\n");

		globalThis.fetch = mockFetch() as typeof fetch;
		const count = createOutput(false);
		await runCli(["search", "--queue", "Q", "--count"], {
			...count.context,
			config: { env },
		});
		expect(count.stdout()).toBe("1\n");

		const create = createOutput(false);
		await runCli(
			[
				"create",
				"--format",
				"json",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
			create.context,
		);
		expect(JSON.parse(create.stdout())).toEqual({
			method: "POST",
			path: "/issues",
			body: { summary: "S", queue: "Q" },
		});

		const update = createOutput(false);
		await runCli(
			["update", "BTB-1", "--summary", "S", "--dry-run"],
			update.context,
		);
		expect(JSON.parse(update.stdout()).method).toBe("PATCH");

		globalThis.fetch = mockFetch() as typeof fetch;
		const transitions = createOutput(false);
		await runCli(["transitions", "BTB-1"], {
			...transitions.context,
			config: { env },
		});
		expect(JSON.parse(transitions.stdout())).toEqual([
			{ id: "close", to: { id: 4, key: "closed" } },
		]);

		globalThis.fetch = mockFetch() as typeof fetch;
		const status = createOutput(false);
		await runCli(["status", "BTB-1", "closed"], {
			...status.context,
			config: { env },
		});
		expect(status.stdout()).toBe("null\n");
	});

	test("uses context-injected config for issue and attachment commands", async () => {
		const names = ["YANDEX_TRACKER_TOKEN", "YANDEX_TRACKER_ORG_ID"] as const;
		const previous = names.map((name) => Bun.env[name]);
		for (const name of names) delete Bun.env[name];
		try {
			globalThis.fetch = mockFetch() as typeof fetch;
			const issue = createOutput(false);
			await runCli(["issue", "BTB-1", "--raw"], {
				...issue.context,
				config: { env },
			});
			expect(issue.stdout()).toContain("Summary");

			globalThis.fetch = mockFetch() as typeof fetch;
			const attachments = createOutput(false);
			await runCli(["attachments", "BTB-1"], {
				...attachments.context,
				config: { env },
			});
			expect(attachments.stdout()).toBe("No attachment links found.\n");
		} finally {
			names.forEach((name, index) => {
				const value = previous[index];
				if (value === undefined) delete Bun.env[name];
				else Bun.env[name] = value;
			});
		}
	});

	test("gates ANSI for color flags, JSON, and versioned envelopes", async () => {
		const forced = createOutput(false);
		await runCli(
			[
				"create",
				"--format",
				"pretty",
				"--color",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
			forced.context,
		);
		expect(forced.stdout()).toContain("\u001b[");

		const disabled = createOutput(true);
		await runCli(
			["create", "--no-color", "--summary", "S", "--queue", "Q", "--dry-run"],
			disabled.context,
		);
		expect(disabled.stdout()).not.toContain("\u001b[");

		const json = createOutput(false);
		await runCli(
			[
				"create",
				"--format",
				"json",
				"--color",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
			json.context,
		);
		expect(json.stdout()).not.toContain("\u001b[");

		const envelope = createOutput(false);
		await runCli(
			[
				"--json",
				"--color",
				"create",
				"--summary",
				"S",
				"--queue",
				"Q",
				"--dry-run",
			],
			envelope.context,
		);
		expect(envelope.stdout()).not.toContain("\u001b[");
	});

	test("preflights output conflicts before every mutation family", async () => {
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls += 1;
			return Response.json({});
		}) as unknown as typeof fetch;
		for (const args of [
			[
				"--json",
				"--format",
				"auto",
				"create",
				"--summary",
				"S",
				"--queue",
				"Q",
			],
			["update", "BTB-1", "--json", "--format", "pretty", "--summary", "S"],
			["status", "BTB-1", "closed", "--json", "--format", "table"],
		]) {
			const output = createOutput(false);
			await expect(
				runCli(args, { ...output.context, config: { env } }),
			).rejects.toThrow();
			expect(JSON.parse(output.stdout())).toMatchObject({
				error: { code: "INVALID_ARGUMENT" },
			});
			expect(output.stdout().match(/"schemaVersion"/g)).toHaveLength(1);
			expect(output.stderr()).toBe("");
		}
		for (const args of [
			["--format", "invalid", "create", "--dry-run"],
			["--format", "pretty", "--format", "table", "create", "--dry-run"],
			["--color", "--no-color", "create", "--dry-run"],
		]) {
			const output = createOutput(false);
			await expect(runCli(args, output.context)).rejects.toThrow();
			expect(output.stdout()).toBe("");
		}
		expect(fetchCalls).toBe(0);
	});

	test("help and version remain conventional despite output options", async () => {
		for (const args of [
			["--json", "--format", "pretty", "--help"],
			["--json", "--format", "pretty", "--version"],
		]) {
			const output = createOutput(false);
			await runCli(args, output.context);
			expect(output.stdout()).not.toContain('"schemaVersion"');
			expect(output.stderr()).toBe("");
		}
	});
});

function createOutput(isTTY = false): {
	context: CommandContext;
	stdout: () => string;
	stderr: () => string;
} {
	let stdout = "";
	let stderr = "";
	return {
		context: {
			stdout: {
				isTTY,
				write(value) {
					stdout += String(value);
					return true;
				},
			},
			stderr: {
				isTTY,
				write(value) {
					stderr += String(value);
					return true;
				},
			},
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}

function mockFetch(): typeof fetch {
	return (async (input, init) => {
		const request = new Request(String(input), init);
		const url = new URL(request.url);
		if (url.pathname.endsWith("/_count")) return Response.json({ count: 1 });
		if (url.pathname.endsWith("/_search")) {
			return Response.json([{ key: "BTB-1" }], {
				headers: { "X-Total-Pages": "1" },
			});
		}
		if (url.pathname.endsWith("/comments")) return Response.json([]);
		if (url.pathname.endsWith("/transitions") && request.method === "GET") {
			return Response.json([{ id: "close", to: { id: 4, key: "closed" } }]);
		}
		if (url.pathname.endsWith("/resolutions")) {
			return Response.json([{ id: 1, key: "fixed", name: "Fixed" }]);
		}
		if (url.pathname.includes("/_execute"))
			return new Response(null, { status: 204 });
		if (url.pathname.endsWith("/issues/BTB-1")) {
			return Response.json({
				key: "BTB-1",
				summary: "Summary",
				description: "",
			});
		}
		return Response.json([{ id: "close", to: { id: 4, key: "closed" } }]);
	}) as typeof fetch;
}
