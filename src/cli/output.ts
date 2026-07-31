import type { CommandContext } from "../commands/types.ts";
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

export function redactSecrets(value: unknown): unknown {
	const configured = [
		Bun.env.YANDEX_TRACKER_TOKEN,
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
		Bun.env.YANDEX_TRACKER_ORG_ID,
	].filter((secret): secret is string => Boolean(secret));
	const secrets = configured
		.flatMap((secret) => [secret, secret.trim()])
		.filter(Boolean);
	const all = [...new Set([...secrets, ...secrets.map(encodeURIComponent)])];
	const active = new WeakSet<object>();
	function visit(input: unknown): unknown {
		if (typeof input === "string")
			return all
				.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), input)
				.replace(
					/((?:token|authorization|credential|secret)(?:\s|[-_])*(?:value)?\s*[:=]\s*)[^\s,}]+/gi,
					"$1[REDACTED]",
				);
		if (typeof input === "bigint")
			throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
		if (!input || typeof input !== "object") return input;
		if (active.has(input))
			throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
		active.add(input);
		try {
			if (Array.isArray(input)) return input.map(visit);
			const result: Record<string, unknown> = {};
			for (const [key, item] of Object.entries(input))
				result[key] = visit(item);
			return result;
		} finally {
			active.delete(input);
		}
	}
	return visit(value);
}

function serialize(value: unknown): string {
	try {
		return JSON.stringify(redactSecrets(value), null, 2);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new CliError("CLI output cannot be serialized", 1, "API_ERROR");
	}
}

export function writeJsonSuccess(context: CommandContext, data: unknown): void {
	const envelope: JsonSuccessEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: true,
		data: data === undefined ? null : data,
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
export function writeCommandOutput(
	context: CommandContext,
	data: unknown,
	json: boolean,
): void {
	if (json) {
		writeJsonSuccess(context, data);
		return;
	}
	context.stdout.write(`${serialize(data)}\n`);
}
export function writeJsonError(
	context: CommandContext,
	error: JsonErrorEnvelope["error"],
): void {
	const envelope: JsonErrorEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: false,
		error,
	};
	context.stdout.write(`${serialize(envelope)}\n`);
}
