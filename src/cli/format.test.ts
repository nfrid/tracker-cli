import { describe, expect, test } from "bun:test";
import { CliError } from "../errors.ts";
import {
	escapeTerminalText,
	formatJson,
	formatPretty,
	formatTable,
	resolveColor,
	resolveOutputFormat,
} from "./format.ts";

describe("pure CLI formatters", () => {
	test("formats deterministic pretty objects, arrays, quoted keys, and controls", () => {
		expect(
			formatPretty({
				z: [{ b: "x", a: 1 }, "tab\nline"],
				"not-a-key": true,
				a: null,
			}),
		).toBe(
			'a: null\n"not-a-key": true\nz:\n  -\n    a: 1\n    b: "x"\n  - "tab\\nline"\n',
		);
	});

	test("formats every table shape as deterministic TSV", () => {
		expect(formatTable([])).toBe("(empty)\n");
		expect(formatTable({})).toBe("(empty)\n");
		expect(formatTable([{}, {}])).toBe("value\n{}\n{}\n");
		expect(formatTable([{ b: 2 }, { a: "x", b: 3 }])).toBe("a\tb\n\t2\nx\t3\n");
		expect(formatTable(["x", "a\tb", { z: 1, a: 2 }])).toBe(
			'value\nx\n"a\\tb"\n{"a":2,"z":1}\n',
		);
		expect(formatTable({ z: { b: 2, a: 1 }, a: "x" })).toBe(
			'a\tx\nz\t{"a":1,"b":2}\n',
		);
		expect(formatTable("line\nvalue")).toBe('value\n"line\\nvalue"\n');
		expect(formatTable(["x", { a: 1 }], { color: true })).toBe(
			'\u001b[1mvalue\u001b[22m\nx\n{"a":1}\n',
		);
		expect(formatTable(1, { color: true })).toBe(
			"\u001b[1mvalue\u001b[22m\n1\n",
		);
	});

	test("does not walk inherited properties or mutate input", () => {
		const value = Object.create({ inherited: "hidden" }) as Record<
			string,
			unknown
		>;
		value.z = 1;
		Object.defineProperty(value, "__proto__", {
			configurable: true,
			enumerable: true,
			value: "safe",
		});
		const beforeKeys = Object.keys(value);
		expect(formatPretty(value)).toContain('__proto__: "safe"');
		expect(formatPretty(value)).not.toContain("hidden");
		expect(Object.keys(value)).toEqual(beforeKeys);
	});

	test("normalizes top-level undefined and rejects cycles and BigInt", () => {
		expect(formatJson(undefined)).toBe("null\n");
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		expect(() => formatPretty(cycle)).toThrow(CliError);
		expect(() => formatTable(1n)).toThrow(CliError);
	});

	test("keeps JSON omission/null rules without invoking accessors", () => {
		let accessed = false;
		const value: Record<string, unknown> = {
			keep: 1,
			omit: undefined,
			functionValue: () => "hidden",
			symbolValue: Symbol("hidden"),
			array: [undefined, () => "hidden", Symbol("hidden")],
		};
		Object.defineProperty(value, "accessor", {
			enumerable: true,
			get() {
				accessed = true;
				return "should not be read";
			},
		});
		expect(formatJson(value)).toBe(
			'{\n  "keep": 1,\n  "array": [\n    null,\n    null,\n    null\n  ]\n}\n',
		);
		expect(accessed).toBe(false);
		expect(formatJson(undefined)).toBe("null\n");
	});

	test("escapes DEL/C1 controls while preserving Unicode and JSON round-trip", () => {
		const dangerous = "é\u001b\u007f\u0080\u009f\r\n\t";
		const json = formatJson({ dangerous });
		expect(json).not.toContain("\u001b");
		expect(
			[...json].some((character) => {
				const code = character.codePointAt(0) ?? 0;
				return code === 0x1b || (code >= 0x7f && code <= 0x9f);
			}),
		).toBe(false);
		expect(JSON.parse(json).dangerous).toBe(dangerous);
		const pretty = formatPretty({ dangerous, [dangerous]: dangerous });
		const table = formatTable([{ dangerous: { value: dangerous } }]);
		for (const output of [pretty, table]) {
			expect(output).not.toContain("\u001b");
			expect(
				[...output].some((character) => {
					const code = character.codePointAt(0) ?? 0;
					return code >= 0x7f && code <= 0x9f;
				}),
			).toBe(false);
		}
		expect(escapeTerminalText("line\r\u001b\u0080\n\t")).toBe(
			"line\\r\\u001b\\u0080\n\t",
		);
	});

	test("resolves auto formats and color only for human output", () => {
		expect(resolveOutputFormat("auto", [], true)).toBe("table");
		expect(resolveOutputFormat("auto", {}, true)).toBe("pretty");
		expect(resolveOutputFormat("auto", {}, false)).toBe("json");
		expect(resolveColor("auto", "json", true)).toBe(false);
		expect(resolveColor("always", "pretty", false)).toBe(true);
		expect(resolveColor("never", "table", true)).toBe(false);
		expect(formatPretty({ key: "value" }, { color: true })).toContain(
			"\u001b[",
		);
		expect(formatPretty({ key: "value" }, { color: true })).toContain("value");
	});
});
