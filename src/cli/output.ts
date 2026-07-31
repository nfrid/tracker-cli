import type { CommandContext } from "../commands/types.ts";
import type { Environment } from "../config.ts";
import { CliError, type CliErrorCode } from "../errors.ts";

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
			if (Array.isArray(input)) return input.map(visit);
			const result: Record<string, unknown> = {};
			for (const [key, item] of Object.entries(input)) {
				Object.defineProperty(result, key, {
					configurable: true,
					enumerable: true,
					value: visit(item),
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
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
	}
}

export function writeJsonSuccess(context: CommandContext, data: unknown): void {
	const envelope: JsonSuccessEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: true,
		data: data === undefined ? null : redactSecrets(data, context.config?.env),
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
export function writeCommandOutput(
	context: CommandContext,
	data: unknown,
	json: boolean,
): void {
	const safeData = redactSecrets(data, context.config?.env);
	if (json) {
		const envelope: JsonSuccessEnvelope = {
			schemaVersion: JSON_SCHEMA_VERSION,
			ok: true,
			data: safeData === undefined ? null : safeData,
		};
		context.stdout.write(`${serialize(envelope)}\n`);
		return;
	}
	context.stdout.write(`${serialize(safeData)}\n`);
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
				configuredSecretVariants(context.config?.env),
			),
		},
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
