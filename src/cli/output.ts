import type { CommandContext } from "../commands/types.ts";
import type { CliErrorCode } from "../errors.ts";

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
	error: {
		code: JsonErrorCode;
		message: string;
	};
};

export function writeJsonSuccess(context: CommandContext, data: unknown): void {
	const envelope: JsonSuccessEnvelope = {
		schemaVersion: JSON_SCHEMA_VERSION,
		ok: true,
		data: data === undefined ? null : data,
	};
	context.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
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

	context.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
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
	context.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
}
