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

	test("does not invoke a context config accessor during redaction", () => {
		const success = output(false);
		let reads = 0;
		Object.defineProperty(success.context, "config", {
			get: () => {
				reads += 1;
				throw new Error("config getter invoked");
			},
		});
		writeCommandOutput(success.context, { token: "visible" }, true);
		writeJsonError(success.context, { code: "API_ERROR", message: "failure" });
		expect(reads).toBe(0);
		expect(success.stdout().match(/"schemaVersion"/g)).toHaveLength(2);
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
