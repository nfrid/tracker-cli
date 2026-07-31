import { readFileSync } from "node:fs";
import { CliError } from "../errors.ts";

/** Read a worklog comment as strict UTF-8 without exposing filesystem details. */
export function readWorklogCommentFile(path: string): string {
	try {
		return new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(readFileSync(path));
	} catch {
		throw new CliError(
			"Unable to read worklog comment file.",
			1,
			"INVALID_ARGUMENT",
		);
	}
}
