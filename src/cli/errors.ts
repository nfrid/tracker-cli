import { z } from "zod";

import type { CommandContext } from "../commands/types.ts";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import {
	JSON_SCHEMA_VERSION,
	type JsonErrorCode,
	type JsonErrorEnvelope,
	writeJsonError,
} from "./output.ts";

export type { JsonErrorCode } from "./output.ts";

export function getJsonErrorCode(error: unknown): JsonErrorCode {
	if (error instanceof CliError) {
		return error.code;
	}

	if (error instanceof z.ZodError) {
		return "CONFIG_ERROR";
	}

	if (error instanceof TrackerApiError) {
		if (error.code === "TIMEOUT" || error.status === 408) {
			return "TIMEOUT";
		}

		switch (error.status) {
			case 401:
				return "AUTH_ERROR";
			case 403:
				return "FORBIDDEN";
			case 404:
				return "NOT_FOUND";
			case 422:
				return "VALIDATION_ERROR";
			case 429:
				return "RATE_LIMIT";
			default:
				break;
		}

		switch (error.code) {
			case "INVALID_RESPONSE":
			case "PARSE_ERROR":
				return "VALIDATION_ERROR";
			default:
				return "API_ERROR";
		}
	}

	if (error instanceof Error && error.name === "CommanderError") {
		return "INVALID_ARGUMENT";
	}

	return "API_ERROR";
}

export function getJsonErrorMessage(
	error: unknown,
	code = getJsonErrorCode(error),
): string {
	if (code === "CONFIG_ERROR") {
		return "Tracker configuration is invalid";
	}

	if (error instanceof TrackerApiError) {
		switch (code) {
			case "AUTH_ERROR":
				return "Tracker authentication failed";
			case "FORBIDDEN":
				return "Tracker access is forbidden";
			case "NOT_FOUND":
				return "Tracker resource was not found";
			case "INVALID_TRANSITION":
				return "Tracker issue transition is invalid";
			case "RATE_LIMIT":
				return "Tracker API rate limit exceeded";
			case "TIMEOUT":
				return "Tracker API request timed out";
			case "VALIDATION_ERROR":
				return "Tracker API returned invalid data";
			default:
				return error.status > 0
					? `Tracker API request failed with status ${error.status}`
					: "Tracker API request failed";
		}
	}

	if (error instanceof CliError) {
		return redactSecrets(error.message);
	}

	if (error instanceof Error) {
		return redactSecrets(error.message);
	}

	return redactSecrets(String(error));
}

export function toJsonError(error: unknown): JsonErrorEnvelope["error"] {
	const code = getJsonErrorCode(error);
	return {
		code,
		message: getJsonErrorMessage(error, code),
	};
}

export function writeCliJsonError(
	context: CommandContext,
	error: unknown,
): void {
	writeJsonError(context, toJsonError(error));
}

export function isJsonErrorEnvelope(
	value: unknown,
): value is JsonErrorEnvelope {
	if (!value || typeof value !== "object") {
		return false;
	}

	const envelope = value as Partial<JsonErrorEnvelope>;
	return (
		envelope.schemaVersion === JSON_SCHEMA_VERSION &&
		envelope.ok === false &&
		typeof envelope.error?.code === "string" &&
		typeof envelope.error?.message === "string"
	);
}

function redactSecrets(message: string): string {
	const secrets = [
		Bun.env.YANDEX_TRACKER_TOKEN,
		Bun.env.YANDEX_TRACKER_CLOUD_ORG_ID,
		Bun.env.YANDEX_TRACKER_ORG_ID,
	].filter((value): value is string => Boolean(value));
	let redacted = message;

	for (const secret of secrets) {
		redacted = redacted.replaceAll(secret, "[REDACTED]");
		redacted = redacted.replaceAll(encodeURIComponent(secret), "[REDACTED]");
	}

	return redacted.replace(
		/((?:token|authorization|credential|secret)(?:\s|[-_])*(?:value)?\s*[:=]\s*)[^\s,}]+/gi,
		"$1[REDACTED]",
	);
}
