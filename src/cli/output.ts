import type { CommandContext, OutputPreferences } from "../commands/types.ts";
import type { Environment } from "../config.ts";
import { CliError, type CliErrorCode } from "../errors.ts";
import {
	formatJson,
	formatPretty,
	formatTable,
	normalizeFormatValue,
	resolveColor,
	resolveOutputFormat,
	safeJsonStringify,
} from "./format.ts";

export const JSON_SCHEMA_VERSION = 1 as const;
export type JsonSuccessEnvelope<T = unknown> = {
	schemaVersion: typeof JSON_SCHEMA_VERSION;
	ok: true;
	data: T;
};
export type JsonErrorCode = CliErrorCode;
export type JsonErrorEnvelope = {
	schemaVersion: typeof JSON_SCHEMA_VERSION;
	ok: false;
	error: { code: JsonErrorCode; message: string };
};

// Short values such as "o" and "x" occur in ordinary URLs and metadata.
// Exact values are always redacted, but substring replacement starts at four
// characters to keep stable output fields intact.
const SUBSTRING_REDACTION_MIN_LENGTH = 4;
const LABEL_PATTERN =
	/((?:token|authorization|credential|secret|org|organization|cloud[-_]?org)(?:\s|[-_])*(?:value)?\s*[:=]\s*)[^\s,}]+/gi;

type SecretVariant = {
	value: string;
	redactSubstrings: boolean;
};

function configuredSecretVariants(environment?: Environment): SecretVariant[] {
	const configured = [
		Bun.env.YANDEX_TRACKER_TOKEN,
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
		Bun.env.YANDEX_TRACKER_ORG_ID,
		environment?.YANDEX_TRACKER_TOKEN,
		environment?.YANDEX_TRACKER_CLOUD_ORG_ID,
		environment?.YANDEX_TRACKER_ORG_ID,
	].filter(
		(secret): secret is string => typeof secret === "string" && Boolean(secret),
	);
	const variants = new Map<string, SecretVariant>();

	for (const secret of configured) {
		addSecretVariant(variants, secret);
		addSecretVariant(variants, secret.trim());
		try {
			addSecretVariant(variants, encodeURIComponent(secret));
			addSecretVariant(variants, encodeURIComponent(secret.trim()));
		} catch {
			// A malformed surrogate cannot be encoded, but the raw value remains safe.
		}
	}

	return [...variants.values()];
}

function addSecretVariant(
	variants: Map<string, SecretVariant>,
	value: string,
): void {
	if (!value) return;
	variants.set(value, {
		value,
		redactSubstrings: value.length >= SUBSTRING_REDACTION_MIN_LENGTH,
	});
}

function redactString(
	input: string,
	variants = configuredSecretVariants(),
): string {
	let result = input;
	for (const secret of variants) {
		if (result === secret.value) return "[REDACTED]";
		if (secret.redactSubstrings) {
			result = result.replaceAll(secret.value, "[REDACTED]");
		}
	}
	return result.replace(LABEL_PATTERN, "$1[REDACTED]");
}

export function redactSecrets(
	value: unknown,
	environment?: Environment,
): unknown {
	const variants = configuredSecretVariants(environment);
	const active = new WeakSet<object>();
	function visit(input: unknown): unknown {
		if (typeof input === "string") return redactString(input, variants);
		if (typeof input === "bigint")
			throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
		if (!input || typeof input !== "object") return input;
		if (active.has(input))
			throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
		active.add(input);
		try {
			if (Array.isArray(input)) {
				const result: unknown[] = new Array(input.length);
				for (let index = 0; index < input.length; index += 1) {
					const descriptor = Object.getOwnPropertyDescriptor(
						input,
						String(index),
					);
					result[index] =
						descriptor && "value" in descriptor
							? visit(descriptor.value)
							: undefined;
				}
				return result;
			}
			const result: Record<string, unknown> = {};
			for (const key of Object.keys(input)) {
				const descriptor = Object.getOwnPropertyDescriptor(input, key);
				Object.defineProperty(result, key, {
					configurable: true,
					enumerable: true,
					value:
						descriptor && "value" in descriptor
							? visit(descriptor.value)
							: null,
					writable: true,
				});
			}
			return result;
		} finally {
			active.delete(input);
		}
	}
	return visit(value);
}

function serialize(value: unknown): string {
	return safeJsonStringify(value, 2);
}

export function writeJsonSuccess(context: CommandContext, data: unknown): void {
	const redacted = redactSecrets(data, contextEnvironment(context));
	const envelope: JsonSuccessEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: true,
		data: normalizeFormatValue(redacted),
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
function defaultOutputPreferences(context: CommandContext): {
	format: OutputPreferences["format"];
	explicitFormat: boolean;
	color: NonNullable<OutputPreferences["color"]>;
	isTTY: boolean;
} {
	const output = context.output ?? context.outputPreferences;
	return {
		format: output?.format ?? "auto",
		explicitFormat:
			output?.explicitFormat ??
			output?.formatExplicit ??
			output?.explicit ??
			false,
		color: output?.color ?? output?.colorMode ?? "auto",
		isTTY: output?.isTTY ?? context.stdout.isTTY === true,
	};
}

/** True when the legacy no-attachment text contract still applies. */
export function isDefaultRawOutput(
	context: CommandContext,
	json: boolean,
): boolean {
	if (json) return false;
	const output = defaultOutputPreferences(context);
	return (
		output.format === "auto" && !output.explicitFormat && output.isTTY === false
	);
}

export function writeCommandOutput(
	context: CommandContext,
	data: unknown,
	json: boolean,
): void {
	const safeData = redactSecrets(data, contextEnvironment(context));
	if (json) {
		const envelope: JsonSuccessEnvelope = {
			schemaVersion: JSON_SCHEMA_VERSION,
			ok: true,
			data: normalizeFormatValue(safeData),
		};
		context.stdout.write(`${serialize(envelope)}\n`);
		return;
	}

	const output = defaultOutputPreferences(context);
	const format = resolveOutputFormat(output.format, safeData, output.isTTY);
	const color = resolveColor(output.color, format, output.isTTY);
	const document =
		format === "json"
			? formatJson(safeData)
			: format === "pretty"
				? formatPretty(safeData, { color })
				: formatTable(safeData, { color });
	context.stdout.write(document);
}
function invalidOutputContext(): CliError {
	return new CliError("CLI output cannot be serialized", 1, "INVALID_ARGUMENT");
}

function contextEnvironment(context: CommandContext): Environment | undefined {
	try {
		if (context === null || typeof context !== "object")
			throw invalidOutputContext();
		let holder: object | null = context;
		let config: unknown;
		const seen = new WeakSet<object>();
		while (holder !== null && holder !== Object.prototype) {
			if (seen.has(holder)) throw invalidOutputContext();
			seen.add(holder);
			const descriptor = Object.getOwnPropertyDescriptor(holder, "config");
			if (descriptor !== undefined) {
				if (!("value" in descriptor)) throw invalidOutputContext();
				config = descriptor.value;
				break;
			}
			holder = Object.getPrototypeOf(holder);
		}
		if (config === undefined || config === null) return undefined;
		if (typeof config !== "object") throw invalidOutputContext();
		const envDescriptor = Object.getOwnPropertyDescriptor(config, "env");
		if (envDescriptor === undefined) return undefined;
		if (!("value" in envDescriptor)) throw invalidOutputContext();
		if (envDescriptor.value === undefined) return undefined;
		if (envDescriptor.value === null || typeof envDescriptor.value !== "object")
			throw invalidOutputContext();
		return snapshotEnvironment(envDescriptor.value);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidOutputContext();
	}
}

function snapshotEnvironment(value: object): Environment {
	const snapshot = Object.create(null) as Environment;
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string") continue;
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !("value" in descriptor))
			throw invalidOutputContext();
		const item = descriptor.value;
		if (item !== undefined && typeof item !== "string")
			throw invalidOutputContext();
		if (!descriptor.enumerable) continue;
		Object.defineProperty(snapshot, key, {
			configurable: true,
			enumerable: true,
			value: item,
			writable: true,
		});
	}
	return snapshot;
}

export function writeJsonError(
	context: CommandContext,
	error: JsonErrorEnvelope["error"],
): void {
	const envelope: JsonErrorEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: false,
		error: {
			code: error.code,
			message: redactString(
				error.message,
				configuredSecretVariants(contextEnvironment(context)),
			),
		},
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
