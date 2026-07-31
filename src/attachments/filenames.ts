import { CliError } from "../errors.ts";

const MAX_FILENAME_BYTES = 240;

/** Parse Content-Disposition parameters without splitting quoted semicolons. */
export function readContentDispositionFilename(
	headers: Headers,
): string | undefined {
	const value = headers.get("content-disposition");
	if (!value) return undefined;
	const parameters = tokenizeDisposition(value);
	const extended = parameters.get("filename*");
	if (extended !== undefined) {
		const decoded = decodeExtendedFilename(extended);
		if (decoded !== undefined) return decoded;
	}
	const plain = parameters.get("filename");
	return plain === undefined || plain === "" ? undefined : plain;
}

export function sanitizeFilename(filename: string): string {
	if (typeof filename !== "string") return "attachment";
	let result = "";
	for (const character of filename) {
		const code = character.codePointAt(0) ?? 0;
		result +=
			isUnsafeCharacter(character, code) || hasUnpairedSurrogate(character)
				? "_"
				: character;
	}
	result = trimUnsafeEnding(result);
	if (!result || result === "." || result === "..") result = "attachment";
	if (result.startsWith(".")) result = `_${result.slice(1)}`;
	if (isReservedWindowsName(result)) result = `_${result}`;
	result = truncateUtf8(result);
	result = trimUnsafeEnding(result);
	if (!result || result === "." || result === ".." || result.startsWith("."))
		result = "attachment";
	if (isReservedWindowsName(result)) result = `_${result}`;
	return truncateUtf8(result) || "attachment";
}

export function normalizeAttachmentFilename(value: unknown): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		hasUnpairedSurrogate(value)
	) {
		throw unsafeFilename();
	}
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (isUnsafeCharacter(character, code)) throw unsafeFilename();
	}
	if (value === "." || value === ".." || value.startsWith("."))
		throw unsafeFilename();
	if (
		/[. ]$/.test(value) ||
		isReservedWindowsName(value) ||
		utf8Bytes(value) > MAX_FILENAME_BYTES
	) {
		throw unsafeFilename();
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

function tokenizeDisposition(value: string): Map<string, string> {
	const result = new Map<string, string>();
	let start = 0;
	let quoted = false;
	let escaped = false;
	for (let index = 0; index <= value.length; index += 1) {
		const character = value[index];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (quoted && character === "\\") {
			escaped = true;
			continue;
		}
		if (character === '"') {
			quoted = !quoted;
			continue;
		}
		if (character !== ";" && index !== value.length) continue;
		if (!quoted) {
			const part = value.slice(start, index).trim();
			const equals = part.indexOf("=");
			if (equals > 0) {
				const name = part.slice(0, equals).trim().toLowerCase();
				let item = part.slice(equals + 1).trim();
				if (item.startsWith('"') && item.endsWith('"') && item.length >= 2) {
					item = item.slice(1, -1).replace(/\\([\\"])/g, "$1");
				} else if (item.includes('"') || item.includes("\\")) {
					item = "";
				}
				if ((name === "filename" || name === "filename*") && item)
					result.set(name, item);
			}
			start = index + 1;
		}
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
		return hasUnpairedSurrogate(decoded) ? undefined : decoded || undefined;
	} catch {
		return undefined;
	}
}

function isUnsafeCharacter(character: string, code: number): boolean {
	return (
		'/\\<>:"|?*'.includes(character) ||
		(code >= 0 && code <= 0x1f) ||
		(code >= 0x7f && code <= 0x9f)
	);
}
function hasUnpairedSurrogate(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				index += 1;
				continue;
			}
			return true;
		}
		if (code >= 0xdc00 && code <= 0xdfff) return true;
	}
	return false;
}
function trimUnsafeEnding(value: string): string {
	return value.replace(/[. ]+$/g, "").trim();
}
function utf8Bytes(value: string): number {
	return new TextEncoder().encode(value).byteLength;
}
function truncateUtf8(value: string): string {
	if (utf8Bytes(value) <= MAX_FILENAME_BYTES) return value;
	let result = "";
	for (const character of value) {
		if (utf8Bytes(result + character) > MAX_FILENAME_BYTES) break;
		result += character;
	}
	return result;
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
function unsafeFilename(): CliError {
	return new CliError("Attachment filename is unsafe.", 1, "INVALID_ARGUMENT");
}
export function isJsonResponse(response: Response): boolean {
	return (
		response.headers.get("content-type")?.includes("application/json") ?? false
	);
}
