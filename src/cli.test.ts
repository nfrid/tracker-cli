import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runCli } from "./cli.ts";
import type { CommandContext } from "./commands/types.ts";

const originalFetch = globalThis.fetch;
const originalEnv = {
	baseUrl: Bun.env.YANDEX_TRACKER_BASE_URL,
	cloudOrgId: Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
	orgId: Bun.env.YANDEX_TRACKER_ORG_ID,
	token: Bun.env.YANDEX_TRACKER_TOKEN,
	tokenType: Bun.env.YANDEX_TRACKER_TOKEN_TYPE,
};

beforeEach(() => {
	Bun.env.YANDEX_TRACKER_BASE_URL = "https://tracker.example/v2";
	Bun.env.YANDEX_TRACKER_ORG_ID = "org-1";
	Bun.env.YANDEX_TRACKER_TOKEN = "test-token";
	Bun.env.YANDEX_TRACKER_TOKEN_TYPE = "oauth";
	delete Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	restoreEnv("YANDEX_TRACKER_BASE_URL", originalEnv.baseUrl);
	restoreEnv("YANDEX_TRACKER_CLOUD_ORG_ID", originalEnv.cloudOrgId);
	restoreEnv("YANDEX_TRACKER_ORG_ID", originalEnv.orgId);
	restoreEnv("YANDEX_TRACKER_TOKEN", originalEnv.token);
	restoreEnv("YANDEX_TRACKER_TOKEN_TYPE", originalEnv.tokenType);
});

describe("runCli", () => {
	test("keeps the formatted issue output contract", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(
			["issue", "BTB-1", "--fields", "summary,assignee"],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			summary: "Inspect linked work",
			assignee: "Ada Lovelace",
		});
		expect(output.stderr()).toBe("");
	});

	test("keeps raw issue references when requested", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(
			["issue", "BTB-1", "--fields", "summary,assignee", "--raw"],
			output.context,
		);

		expect(JSON.parse(output.stdout())).toEqual({
			summary: "Inspect linked work",
			assignee: {
				display: "Ada Lovelace",
				cloudUid: "hidden",
			},
		});
		expect(output.stderr()).toBe("");
	});

	test("reports when an issue has no attachment links", async () => {
		mockIssueFetch();
		const output = createOutput();

		await runCli(["attachments", "BTB-1"], output.context);

		expect(output.stdout()).toBe("No attachment links found.\n");
		expect(output.stderr()).toBe("");
	});

	test("routes help to stdout without diagnostics", async () => {
		const output = createOutput();

		await runCli(["--help"], output.context);

		expect(output.stdout()).toContain("Usage: tracker-cli");
		expect(output.stderr()).toBe("");
	});

	test("rejects a missing issue key without writing data", async () => {
		const output = createOutput();

		await expect(runCli(["issue"], output.context)).rejects.toThrow(
			"missing required argument 'issue-key'",
		);
		expect(output.stdout()).toBe("");
	});
});

function mockIssueFetch(): void {
	globalThis.fetch = (async (input) => {
		const url = String(input);

		if (url.includes("/comments")) {
			return Response.json([]);
		}

		return Response.json({
			key: "BTB-1",
			summary: "Inspect linked work",
			assignee: {
				display: "Ada Lovelace",
				cloudUid: "hidden",
			},
		});
	}) as typeof fetch;
}

function createOutput(): {
	context: CommandContext;
	stdout(): string;
	stderr(): string;
} {
	let stdout = "";
	let stderr = "";

	return {
		context: {
			stdout: {
				write(chunk) {
					stdout += String(chunk);
					return true;
				},
			},
			stderr: {
				write(chunk) {
					stderr += String(chunk);
					return true;
				},
			},
		},
		stdout: () => stdout,
		stderr: () => stderr,
	};
}

function restoreEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete Bun.env[name];
		return;
	}

	Bun.env[name] = value;
}
