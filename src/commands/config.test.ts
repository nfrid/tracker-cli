import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configCommand } from "./config.ts";
import type { CommandContext } from "./types.ts";

describe("config command", () => {
	test("shows sanitized effective values in plain and JSON output", () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-command-"),
		);
		try {
			writeFileSync(
				join(root, ".tracker.json"),
				'{"queue":"BTB","boardId":42}',
			);
			for (const args of [["show"], ["show", "--json"]]) {
				const output = createOutput();
				configCommand.run(args, {
					...output.context,
					config: {
						cwd: root,
						env: {
							YANDEX_TRACKER_TOKEN: "secret-token",
							YANDEX_TRACKER_ORG_ID: "org-secret",
						},
					},
				});
				const value = JSON.parse(output.stdout());
				const data = value.data ?? value;
				expect(data.config.queue).toBe("BTB");
				expect(data.credentials).toEqual({
					token: "configured",
					orgId: "configured",
					cloudOrgId: "missing",
				});
				expect(output.stdout()).not.toContain("secret-token");
				expect(output.stdout()).not.toContain("org-secret");
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps short credentials from corrupting sanitized config output", () => {
		const output = createOutput();
		configCommand.run(["show", "--json"], {
			...output.context,
			config: {
				cwd: "/tmp",
				env: {
					YANDEX_TRACKER_TOKEN: "x",
					YANDEX_TRACKER_ORG_ID: "o",
				},
			},
		});
		const data = JSON.parse(output.stdout()).data;
		expect(data.config.authType).toBe("oauth");
		expect(data.sources.baseUrl).toBe("default");
		expect(data.credentials).toEqual({
			token: "configured",
			orgId: "configured",
			cloudOrgId: "missing",
		});
	});

	test("preserves prototype-ish status map keys in JSON output", () => {
		const root = mkdtempSync(
			join(process.env.TMPDIR ?? "/tmp", "tracker-cli-command-"),
		);
		const originalPolluted = (Object.prototype as { polluted?: unknown })
			.polluted;
		try {
			writeFileSync(
				join(root, ".tracker.json"),
				'{"statusMap":{"__proto__":"blocked","constructor":"built","prototype":"shape"}}',
			);
			const output = createOutput();
			configCommand.run(["show", "--json"], {
				...output.context,
				config: { cwd: root, env: {} },
			});
			const map = JSON.parse(output.stdout()).data.config.statusMap;
			expect(map).toEqual(
				JSON.parse(
					'{"__proto__":"blocked","constructor":"built","prototype":"shape"}',
				),
			);
			expect((Object.prototype as { polluted?: unknown }).polluted).toBe(
				originalPolluted,
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("check reports valid true and rejects missing authentication", () => {
		const valid = createOutput();
		configCommand.run(["check", "--json"], {
			...valid.context,
			config: {
				cwd: "/tmp",
				env: { YANDEX_TRACKER_TOKEN: "token", YANDEX_TRACKER_ORG_ID: "org" },
			},
		});
		expect(JSON.parse(valid.stdout()).data.valid).toBe(true);

		const invalid = createOutput();
		expect(() =>
			configCommand.run(["check", "--json"], {
				...invalid.context,
				config: { cwd: "/tmp", env: {} },
			}),
		).toThrow(/YANDEX_TRACKER_TOKEN/);
	});
});

function createOutput(): {
	context: CommandContext;
	stdout: () => string;
} {
	let stdout = "";
	return {
		context: {
			stdout: {
				write(value) {
					stdout += String(value);
					return true;
				},
			},
			stderr: { write: () => true },
		},
		stdout: () => stdout,
	};
}
