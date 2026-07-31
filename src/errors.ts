export type CliErrorCode =
	| "INVALID_ARGUMENT"
	| "CONFIG_ERROR"
	| "AUTH_ERROR"
	| "FORBIDDEN"
	| "NOT_FOUND"
	| "VALIDATION_ERROR"
	| "RATE_LIMIT"
	| "TIMEOUT"
	| "API_ERROR"
	| "INVALID_TRANSITION";

export class CliError extends Error {
	constructor(
		message: string,
		readonly exitCode = 1,
		readonly code: CliErrorCode = "INVALID_ARGUMENT",
	) {
		super(message);
		this.name = "CliError";
	}
}
