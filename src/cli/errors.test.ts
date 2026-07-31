import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import { getJsonErrorCode, toJsonError, writeCliJsonError } from "./errors.ts";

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
