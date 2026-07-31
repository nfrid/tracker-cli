import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import {
	getJsonErrorCode,
	isJsonErrorEnvelope,
	toJsonError,
	writeCliJsonError,
} from "./errors.ts";
import { redactSecrets, writeJsonError, writeJsonSuccess } from "./output.ts";

function createOutput(): {
	context: Parameters<typeof writeCliJsonError>[0];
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

describe("JSON CLI error contract", () => {
	test("maps stable API error codes", () => {
		const cases = [
			[401, "AUTH_ERROR"],
			[403, "FORBIDDEN"],
			[404, "NOT_FOUND"],
			[409, "API_ERROR"],
			[422, "VALIDATION_ERROR"],
			[429, "RATE_LIMIT"],
			[500, "API_ERROR"],
		] as const;

		for (const [status, code] of cases) {
			expect(getJsonErrorCode(new TrackerApiError("secret", status))).toBe(
				code,
			);
		}
	});

	test("maps timeout and explicit transition errors", () => {
		expect(
			getJsonErrorCode(
				new TrackerApiError("timeout", 0, "", { code: "TIMEOUT" }),
			),
		).toBe("TIMEOUT");
		expect(
			getJsonErrorCode(
				new CliError("transition is not allowed", 1, "INVALID_TRANSITION"),
			),
		).toBe("INVALID_TRANSITION");
	});

	test("maps configuration validation errors", () => {
		let configError: unknown;
		try {
			z.object({ token: z.string() }).parse({});
		} catch (error) {
			configError = error;
		}
		expect(getJsonErrorCode(configError)).toBe("CONFIG_ERROR");
	});

	test("does not put API response bodies in messages", () => {
		const result = toJsonError(
			new TrackerApiError(
				"request failed with token=super-secret",
				401,
				'{"token":"super-secret"}',
			),
		);

		expect(result).toEqual({
			code: "AUTH_ERROR",
			message: "Tracker authentication failed",
		});
		expect(JSON.stringify(result)).not.toContain("super-secret");
	});

	test("rejects unknown error codes", () => {
		expect(
			isJsonErrorEnvelope({
				schemaVersion: 1,
				ok: false,
				error: { code: "UNKNOWN", message: "x" },
			}),
		).toBe(false);
	});

	test("redacts labels and preserves repeated references", () => {
		Bun.env.YANDEX_TRACKER_TOKEN = "token-value";
		const shared = { value: "token-value" };
		expect(redactSecrets({ a: shared, b: shared })).toEqual({
			a: { value: "[REDACTED]" },
			b: { value: "[REDACTED]" },
		});
		expect(
			redactSecrets(
				"token: abc authorization=def credential: ghi secret=value",
			),
		).toBe(
			"token: [REDACTED] authorization=[REDACTED] credential: [REDACTED] secret=[REDACTED]",
		);
	});

	test("redacts padded configured and encoded values in success and errors", () => {
		const previous = [
			Bun.env.YANDEX_TRACKER_TOKEN,
			Bun.env.YANDEX_TRACKER_ORG_ID,
			Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
		];
		Bun.env.YANDEX_TRACKER_TOKEN = "  padded/token  ";
		Bun.env.YANDEX_TRACKER_ORG_ID = " org/one ";
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID = " cloud two ";
		const output = createOutput();
		writeJsonSuccess(output.context, {
			ordinary: "keep",
			value:
				"padded/token org/one cloud two padded%2Ftoken org%2Fone cloud%20two",
		});
		writeCliJsonError(
			output.context,
			new CliError("ordinary padded/token org/one cloud two"),
		);
		expect(output.stdout()).toContain("keep");
		expect(output.stdout()).not.toContain("padded/token");
		expect(output.stdout()).not.toContain("org/one");
		expect(output.stdout()).not.toContain("cloud two");
		expect(output.stdout()).not.toContain("padded%2Ftoken");
		expect(output.stdout()).not.toContain("org%2Fone");
		expect(output.stdout()).not.toContain("cloud%20two");
		for (const [key, value] of [
			["YANDEX_TRACKER_TOKEN", previous[0]],
			["YANDEX_TRACKER_ORG_ID", previous[1]],
			["YANDEX_TRACKER_CLOUD_ORG_ID", previous[2]],
		] as const) {
			if (value === undefined) delete Bun.env[key];
			else Bun.env[key] = value;
		}
	});

	test("keeps short secrets out of metadata while redacting data and messages", () => {
		const previous = [
			Bun.env.YANDEX_TRACKER_TOKEN,
			Bun.env.YANDEX_TRACKER_ORG_ID,
			Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
		];
		Bun.env.YANDEX_TRACKER_TOKEN = "x";
		Bun.env.YANDEX_TRACKER_ORG_ID = "o";
		delete Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID;
		try {
			const errorOutput = createOutput();
			writeJsonError(errorOutput.context, {
				code: "CONFIG_ERROR",
				message: "oauth/default/CONFIG_ERROR token=x authorization=o",
			});
			const envelope = JSON.parse(errorOutput.stdout());
			expect(isJsonErrorEnvelope(envelope)).toBe(true);
			expect(envelope.error.code).toBe("CONFIG_ERROR");
			expect(envelope.error.message).toContain("oauth/default/CONFIG_ERROR");
			expect(envelope.error.message).toContain("token=[REDACTED]");
			expect(envelope.error.message).toContain("authorization=[REDACTED]");

			const successOutput = createOutput();
			writeJsonSuccess(successOutput.context, {
				config: { authType: "oauth", source: "default" },
				exact: "x",
				labeled: "token=x",
			});
			const data = JSON.parse(successOutput.stdout()).data;
			expect(data.config).toEqual({ authType: "oauth", source: "default" });
			expect(data.exact).toBe("[REDACTED]");
			expect(data.labeled).toBe("token=[REDACTED]");
		} finally {
			for (const [key, value] of [
				["YANDEX_TRACKER_TOKEN", previous[0]],
				["YANDEX_TRACKER_ORG_ID", previous[1]],
				["YANDEX_TRACKER_CLOUD_ORG_ID", previous[2]],
			] as const) {
				if (value === undefined) delete Bun.env[key];
				else Bun.env[key] = value;
			}
		}
	});

	test("normalizes cycles and BigInt without partial output", () => {
		const output = createOutput();
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		expect(() => writeJsonSuccess(output.context, cycle)).toThrow(CliError);
		expect(() => writeJsonSuccess(output.context, 1n)).toThrow(CliError);
		expect(output.stdout()).toBe("");
	});

	test("writes one versioned error document", () => {
		const output = createOutput();
		writeCliJsonError(output.context, new CliError("bad argument"));

		expect(JSON.parse(output.stdout())).toEqual({
			schemaVersion: 1,
			ok: false,
			error: { code: "INVALID_ARGUMENT", message: "bad argument" },
		});
		expect(output.stderr()).toBe("");
	});
});
