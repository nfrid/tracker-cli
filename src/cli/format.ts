import { CliError } from "../errors.ts";

export type OutputFormat = "auto" | "json" | "pretty" | "table";
export type ColorMode = "auto" | "always" | "never";

export type FormatOptions = {
	/** Color only syntax: keys, headers, and list separators, never values. */
	color?: boolean;
};

const ANSI_BOLD = "\u001b[1m";
const ANSI_DIM = "\u001b[2m";
const ANSI_RESET = "\u001b[22m";

function paint(value: string, color: boolean, ansi: string): string {
	return color ? `${ansi}${value}${ANSI_RESET}` : value;
}

/**
 * Convert arbitrary command data to a JSON-safe copy without mutating it.
 * Own enumerable data properties are used deliberately; inherited and accessor
 * properties are never walked. Repeated references are fine, cycles are not.
 */
function serializationError(): CliError {
	return new CliError("CLI output cannot be serialized", 1, "API_ERROR");
}

function unicodeEscape(character: string): string {
	const code = character.codePointAt(0) ?? 0;
	return `\\u${code.toString(16).padStart(4, "0")}`;
}

/** Escape terminal-dangerous DEL/C1 characters after JSON serialization. */
export function escapeJsonTerminalControls(value: string): string {
	return value.replace(/[\u007f-\u009f]/gu, unicodeEscape);
}

/** Escape terminal controls in human diagnostics while retaining LF/tab. */
export function escapeTerminalText(value: string): string {
	let result = "";
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code === 0x0a || code === 0x09) {
			result += character;
		} else if (code === 0x0d) {
			result += "\\r";
		} else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
			result += unicodeEscape(character);
		} else {
			result += character;
		}
	}
	return result;
}

/** JSON.stringify with terminal-safe C1/DEL escaping and safe null fallback. */
export function safeJsonStringify(
	value: unknown,
	space?: string | number,
): string {
	try {
		const serialized = JSON.stringify(value, null, space);
		return escapeJsonTerminalControls(
			serialized === undefined ? "null" : serialized,
		);
	} catch {
		throw serializationError();
	}
}

function visitOwnArray(
	input: unknown[],
	visit: (value: unknown) => unknown,
	preserveUndefined: boolean,
): unknown[] {
	const result: unknown[] = new Array(input.length);
	for (let index = 0; index < input.length; index += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
		if (!descriptor) {
			if (!preserveUndefined) result[index] = null;
			continue;
		}
		result[index] =
			descriptor && "value" in descriptor
				? visit(descriptor.value)
				: preserveUndefined
					? undefined
					: null;
	}
	return result;
}

function normalizeValue(value: unknown, preserveUndefined: boolean): unknown {
	const active = new WeakSet<object>();

	function visit(input: unknown): unknown {
		if (input === undefined) return preserveUndefined ? undefined : null;
		if (input === null) return null;
		if (typeof input === "bigint") throw serializationError();
		if (typeof input === "number" && !Number.isFinite(input)) return null;
		if (typeof input === "function" || typeof input === "symbol") {
			return preserveUndefined ? undefined : null;
		}
		if (typeof input !== "object") return input;
		if (active.has(input)) throw serializationError();
		active.add(input);
		try {
			if (Array.isArray(input)) {
				return visitOwnArray(input, visit, preserveUndefined);
			}
			const result = Object.create(null) as Record<string, unknown>;
			for (const key of Object.keys(input)) {
				const descriptor = Object.getOwnPropertyDescriptor(input, key);
				Object.defineProperty(result, key, {
					configurable: true,
					enumerable: true,
					writable: true,
					value:
						descriptor && "value" in descriptor
							? visit(descriptor.value)
							: preserveUndefined
								? undefined
								: null,
				});
			}
			return result;
		} finally {
			active.delete(input);
		}
	}

	const normalized = visit(value);
	return normalized === undefined ? null : normalized;
}

/** Normalize to a safe human-format value. */
export function normalizeFormatValue(value: unknown): unknown {
	return normalizeValue(value, false);
}

/** Format an unwrapped, indented JSON document. */
export function formatJson(value: unknown): string {
	return `${safeJsonStringify(normalizeValue(value, true), 2)}\n`;
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function prettyKey(key: string, color: boolean): string {
	const rendered = IDENTIFIER_KEY.test(key) ? key : safeJsonStringify(key);
	return paint(rendered, color, ANSI_BOLD);
}

function isPrettyComposite(value: unknown): boolean {
	return (
		value !== null &&
		typeof value === "object" &&
		((Array.isArray(value) && value.length > 0) ||
			(!Array.isArray(value) && Object.keys(value).length > 0))
	);
}

function indentLines(value: string, spaces: number): string {
	const prefix = " ".repeat(spaces);
	return value
		.split("\n")
		.map((line) => (line.length === 0 ? line : `${prefix}${line}`))
		.join("\n");
}

function prettyScalar(value: unknown): string {
	return safeJsonStringify(value);
}

function prettyValue(value: unknown, indent: number, color: boolean): string {
	if (!isPrettyComposite(value)) {
		if (Array.isArray(value) && value.length === 0) return "[]";
		if (value !== null && typeof value === "object" && !Array.isArray(value)) {
			return "{}";
		}
		return prettyScalar(value);
	}

	if (Array.isArray(value)) {
		return value
			.map((item) => {
				const marker = paint("-", color, ANSI_DIM);
				if (isPrettyComposite(item)) {
					return `${marker}\n${indentLines(prettyValue(item, 0, color), 2)}`;
				}
				return `${marker} ${prettyValue(item, indent + 2, color)}`;
			})
			.join("\n");
	}

	return Object.keys(value as Record<string, unknown>)
		.sort()
		.map((key) => {
			const item = (value as Record<string, unknown>)[key];
			const label = `${prettyKey(key, color)}:`;
			if (isPrettyComposite(item)) {
				return `${label}\n${indentLines(prettyValue(item, 0, color), 2)}`;
			}
			return `${label} ${prettyValue(item, indent + 2, color)}`;
		})
		.join("\n");
}

/** Format deterministic YAML-like human-readable output. */
export function formatPretty(
	value: unknown,
	options: FormatOptions = {},
): string {
	const normalized = normalizeFormatValue(value);
	return `${prettyValue(normalized, 0, options.color === true)}\n`;
}

function stableJson(value: unknown): string {
	if (value === null || typeof value !== "object")
		return safeJsonStringify(value);
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	return `{${Object.keys(value as Record<string, unknown>)
		.sort()
		.map(
			(key) =>
				`${safeJsonStringify(key)}:${stableJson(
					(value as Record<string, unknown>)[key],
				)}`,
		)
		.join(",")}}`;
}

function isUnsafeTableString(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
	}
	return false;
}

function tableCell(value: unknown): string {
	if (value === undefined) return "";
	if (typeof value === "string") {
		return isUnsafeTableString(value) ? safeJsonStringify(value) : value;
	}
	if (value !== null && typeof value === "object") return stableJson(value);
	return safeJsonStringify(value);
}

function tableHeader(value: string, color: boolean): string {
	const rendered = isUnsafeTableString(value)
		? safeJsonStringify(value)
		: value;
	return paint(rendered, color, ANSI_BOLD);
}

/** Format deterministic TSV without padding or truncation. */
export function formatTable(
	value: unknown,
	options: FormatOptions = {},
): string {
	const normalized = normalizeFormatValue(value);
	const color = options.color === true;

	if (Array.isArray(normalized)) {
		if (normalized.length === 0) return "(empty)\n";
		const objectArray = normalized.every(
			(item) =>
				item !== null && typeof item === "object" && !Array.isArray(item),
		);
		if (objectArray) {
			const keys = [
				...new Set(
					normalized.flatMap((item) =>
						Object.keys(item as Record<string, unknown>),
					),
				),
			].sort();
			if (keys.length === 0) {
				return `${tableHeader("value", color)}\n${normalized
					.map(() => "{}")
					.join("\n")}\n`;
			}
			const lines = [keys.map((key) => tableHeader(key, color)).join("\t")];
			for (const item of normalized) {
				lines.push(
					keys
						.map((key) => tableCell((item as Record<string, unknown>)[key]))
						.join("\t"),
				);
			}
			return `${lines.join("\n")}\n`;
		}
		return `${tableHeader("value", color)}\n${normalized.map(tableCell).join("\n")}\n`;
	}

	if (normalized !== null && typeof normalized === "object") {
		const keys = Object.keys(normalized as Record<string, unknown>).sort();
		if (keys.length === 0) return "(empty)\n";
		const lines = keys.map(
			(key) =>
				`${tableHeader(key, color)}\t${tableCell(
					(normalized as Record<string, unknown>)[key],
				)}`,
		);
		return `${lines.join("\n")}\n`;
	}

	return `${tableHeader("value", color)}\n${tableCell(normalized)}\n`;
}

export function resolveOutputFormat(
	requested: OutputFormat,
	value: unknown,
	isTTY?: boolean,
): Exclude<OutputFormat, "auto"> {
	if (requested !== "auto") return requested;
	return isTTY && Array.isArray(value) ? "table" : isTTY ? "pretty" : "json";
}

export function resolveColor(
	mode: ColorMode,
	format: Exclude<OutputFormat, "auto">,
	isTTY?: boolean,
): boolean {
	if (format === "json") return false;
	if (mode === "always") return true;
	return mode === "auto" && isTTY === true;
}

export function isOutputFormat(value: string): value is OutputFormat {
	return (
		value === "auto" ||
		value === "json" ||
		value === "pretty" ||
		value === "table"
	);
}

/** Short alias for embedders that call the resolver generically. */
export const resolveFormat = resolveOutputFormat;
