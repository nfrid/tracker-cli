import { describe, expect, test } from "bun:test";
import type { CommandContext } from "../commands/types.ts";
import { writeCommandOutput } from "./output.ts";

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
});
