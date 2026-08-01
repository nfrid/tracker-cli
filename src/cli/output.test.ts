import { describe, expect, test } from "bun:test";
import type { CommandContext } from "../commands/types.ts";
import { CliError } from "../errors.ts";
import {
	writeCommandOutput,
	writeJsonError,
	writeJsonSuccess,
} from "./output.ts";

function output(
	isTTY?: boolean,
	format?: "auto" | "json" | "pretty" | "table",
) {
	let stdout = "";
	const context: CommandContext = {
		stdout: {
			...(isTTY === undefined ? {} : { isTTY }),
			write(value) {
				stdout += String(value);
				return true;
			},
		},
		stderr: { write: () => true },
		...(format === undefined
			? {}
			: {
					output: {
						format,
						explicitFormat: true,
						color: "never",
						isTTY: isTTY === true,
					},
				}),
	};
	return { context, stdout: () => stdout };
}

describe("central CLI output", () => {
	test("uses raw indented JSON for default non-TTY and pretty for TTY", () => {
		const nonTTY = output(false);
		writeCommandOutput(nonTTY.context, { b: 2, a: 1 }, false);
		expect(nonTTY.stdout()).toBe('{\n  "b": 2,\n  "a": 1\n}\n');

		const tty = output(true);
		writeCommandOutput(tty.context, { b: 2, a: 1 }, false);
		expect(tty.stdout()).toBe(
			"\u001b[1ma\u001b[22m: 1\n\u001b[1mb\u001b[22m: 2\n",
		);
	});

	test("explicit JSON is unwrapped and JSON envelopes stay versioned", () => {
		const explicit = output(false, "json");
		writeCommandOutput(explicit.context, { a: 1 }, false);
		expect(explicit.stdout()).toBe('{\n  "a": 1\n}\n');

		const envelope = output(false, "pretty");
		writeCommandOutput(envelope.context, { a: 1 }, true);
		expect(JSON.parse(envelope.stdout())).toEqual({
			schemaVersion: 1,
			ok: true,
			data: { a: 1 },
		});
	});

	test("normalizes JSON envelopes without invoking accessors or toJSON", () => {
		const envelope = output(false);
		let accessed = false;
		const data: Record<string, unknown> = {
			undefinedValue: undefined,
			functionValue: () => "hidden",
			symbolValue: Symbol("hidden"),
			toJSON() {
				accessed = true;
				return "hidden";
			},
		};
		Object.defineProperty(data, "accessor", {
			enumerable: true,
			get() {
				accessed = true;
				return "hidden";
			},
		});
		writeCommandOutput(envelope.context, data, true);
		expect(accessed).toBe(false);
		expect(JSON.parse(envelope.stdout())).toEqual({
			schemaVersion: 1,
			ok: true,
			data: {
				accessor: null,
				functionValue: null,
				symbolValue: null,
				toJSON: null,
				undefinedValue: null,
			},
		});

		const topLevel = output(false);
		writeJsonSuccess(topLevel.context, undefined);
		expect(JSON.parse(topLevel.stdout()).data).toBeNull();
	});

	test("redacts a proxied environment without invoking its getter", () => {
		const success = output(false);
		let reads = 0;
		const environment = new Proxy(
			Object.defineProperty({}, "YANDEX_TRACKER_TOKEN", {
				enumerable: false,
				value: "safe-token",
			}),
			{
				get() {
					reads += 1;
					return undefined;
				},
			},
		);
		Object.defineProperty(success.context, "config", {
			value: { env: environment },
		});
		writeCommandOutput(success.context, { credential: "safe-token" }, true);
		expect(reads).toBe(0);
		expect(JSON.parse(success.stdout()).data.credential).toBe("[REDACTED]");
	});

	test("rejects config and environment accessors before writing success output", () => {
		for (const kind of ["config", "env"] as const) {
			const success = output(false);
			let reads = 0;
			if (kind === "config") {
				Object.defineProperty(success.context, "config", {
					get: () => {
						reads += 1;
						return { env: { YANDEX_TRACKER_TOKEN: "secret" } };
					},
				});
			} else {
				Object.defineProperty(success.context, "config", {
					value: Object.defineProperty({}, "env", {
						get: () => {
							reads += 1;
							return { YANDEX_TRACKER_TOKEN: "secret" };
						},
					}),
				});
			}
			expect(() =>
				writeCommandOutput(success.context, { token: "secret" }, true),
			).toThrow(CliError);
			expect(reads).toBe(0);
			expect(success.stdout()).toBe("");
		}
	});

	test("rejects malformed environment values before writing success output", () => {
		const success = output(false);
		Object.defineProperty(success.context, "config", {
			value: { env: { YANDEX_TRACKER_TOKEN: { leaked: true } } },
		});
		expect(() =>
			writeCommandOutput(success.context, { token: "secret" }, true),
		).toThrow(CliError);
		expect(success.stdout()).toBe("");
	});

	test("supports class config data and ignores inherited environment values", () => {
		const success = output(false);
		const inherited = { YANDEX_TRACKER_TOKEN: "inherited-secret" };
		const environment = Object.create(inherited) as Record<
			string,
			string | undefined
		>;
		environment.YANDEX_TRACKER_TOKEN = "own-secret";
		class ContextWithConfig {}
		Object.defineProperty(ContextWithConfig.prototype, "config", {
			configurable: true,
			value: { env: environment },
		});
		const context = Object.assign(
			new ContextWithConfig(),
			success.context,
		) as CommandContext;
		writeCommandOutput(
			context,
			{
				own: "own-secret",
				inherited: "inherited-secret",
			},
			true,
		);
		const data = JSON.parse(success.stdout()).data;
		expect(data.own).toBe("[REDACTED]");
		expect(data.inherited).toBe("inherited-secret");
	});

	test("normalizes control bytes and rejects unsafe envelope data atomically", () => {
		const error = output(false);
		writeJsonError(error.context, {
			code: "API_ERROR",
			message: "bad\u001b\u007f\u0080",
		});
		expect(error.stdout()).not.toContain("\u001b");
		expect(JSON.parse(error.stdout()).error.message).toBe(
			"bad\u001b\u007f\u0080",
		);

		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		const cycleOutput = output(false);
		expect(() => writeCommandOutput(cycleOutput.context, cycle, true)).toThrow(
			CliError,
		);
		expect(cycleOutput.stdout()).toBe("");
		const bigintOutput = output(false);
		expect(() => writeJsonSuccess(bigintOutput.context, 1n)).toThrow(CliError);
		expect(bigintOutput.stdout()).toBe("");
	});
});
