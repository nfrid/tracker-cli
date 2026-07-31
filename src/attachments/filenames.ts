import { CliError } from "../errors.ts";

/** Read a filename without throwing on malformed RFC 5987 or quoted input. */
export function readContentDispositionFilename(
	headers: Headers,
): string | undefined {
	const value = headers.get("content-disposition");
	if (!value) return undefined;
	const parameters = parseDispositionParameters(value);
	const extended = parameters.get("filename*");
	if (extended !== undefined) {
		const decoded = decodeExtendedFilename(extended);
		if (decoded !== undefined) return decoded;
	}
	const plain = parameters.get("filename");
	return plain === undefined || plain === "" ? undefined : plain;
}

/**
 * Make an API or user filename a single safe, visible path component. This
 * deliberately does not use basename: slash and backslash are unsafe data.
 */
export function sanitizeFilename(filename: string): string {
	if (typeof filename !== "string") return "attachment";
	let result = "";
	for (const character of filename) {
		const code = character.codePointAt(0) ?? 0;
		result +=
			character === "/" ||
			character === "\\" ||
			(code >= 0 && code <= 0x1f) ||
			(code >= 0x7f && code <= 0x9f)
				? "_"
				: character;
	}
	result = result.replace(/[. ]+$/g, "").trim();
	if (result === "" || result === "." || result === "..") result = "attachment";
	if (result.startsWith(".")) result = `_${result.slice(1)}`;
	if (isReservedWindowsName(result)) result = `_${result}`;
	// Keep a useful Unicode name while staying within common filesystem limits.
	if (result.length > 240) result = result.slice(0, 240);
	return result || "attachment";
}

export function normalizeAttachmentFilename(value: unknown): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new CliError(
			"Attachment filename must be a non-empty safe string.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (
			character === "/" ||
			character === "\\" ||
			(code >= 0 && code <= 0x1f) ||
			(code >= 0x7f && code <= 0x9f)
		) {
			throw new CliError(
				"Attachment filename contains unsafe characters.",
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	if (value === "." || value === ".." || value.startsWith(".")) {
		throw new CliError(
			"Attachment filename must not be a hidden path.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (/[. ]$/.test(value) || isReservedWindowsName(value)) {
		throw new CliError(
			"Attachment filename has an unsafe trailing or reserved name.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (value.length > 240) {
		throw new CliError(
			"Attachment filename is too long.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return value;
}

export function ensureExtension(filename: string, headers: Headers): string {
	if (/\.[a-z0-9]{2,5}$/i.test(filename)) return filename;
	const contentType = headers.get("content-type")?.split(";")[0];
	const extension =
		contentType === "image/png"
			? ".png"
			: contentType === "image/jpeg"
				? ".jpg"
				: contentType === "image/gif"
					? ".gif"
					: undefined;
	return extension ? `${filename}${extension}` : filename;
}

function parseDispositionParameters(value: string): Map<string, string> {
	const result = new Map<string, string>();
	const parts = value.split(";");
	for (let index = 1; index < parts.length; index += 1) {
		const part = parts[index]?.trim();
		if (!part) continue;
		const equals = part.indexOf("=");
		if (equals <= 0) continue;
		const name = part.slice(0, equals).trim().toLowerCase();
		let item = part.slice(equals + 1).trim();
		if (item.startsWith('"') && item.endsWith('"') && item.length >= 2) {
			item = item.slice(1, -1).replace(/\\([\\"])/g, "$1");
		}
		if (name === "filename" || name === "filename*") result.set(name, item);
	}
	return result;
}

function decodeExtendedFilename(value: string): string | undefined {
	const match = value.match(/^([^']*)'[^']*'(.*)$/);
	if (!match?.[2]) return undefined;
	const charset = (match[1] ?? "").toLowerCase();
	if (charset !== "utf-8" && charset !== "") return undefined;
	try {
		const decoded = decodeURIComponent(match[2]);
		return decoded || undefined;
	} catch {
		return undefined;
	}
}

function isReservedWindowsName(value: string): boolean {
	const stem = value.split(".")[0]?.toUpperCase();
	return (
		stem === "CON" ||
		stem === "PRN" ||
		stem === "AUX" ||
		stem === "NUL" ||
		/^COM[1-9]$/.test(stem ?? "") ||
		/^LPT[1-9]$/.test(stem ?? "")
	);
}

export function isJsonResponse(response: Response): boolean {
	return (
		response.headers.get("content-type")?.includes("application/json") ?? false
	);
}
