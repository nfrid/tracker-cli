/** A caller supplied identifier must remain an opaque primitive string. */
export class TrackerIdentifierError extends TypeError {
	override readonly name = "TrackerIdentifierError";

	constructor(message = "Tracker identifier must be a non-empty string") {
		super(message);
	}
}

/**
 * Validate an issue/resource identifier without coercing objects or trimming its
 * opaque value. Whitespace inside an identifier is preserved; only a
 * whitespace-only value is rejected.
 */
export function normalizeOpaqueIdentifier(value: unknown): string {
	if (typeof value !== "string") {
		throw new TrackerIdentifierError(
			"Tracker identifier must be a primitive string",
		);
	}

	if (value.trim() === "") {
		throw new TrackerIdentifierError(
			"Tracker identifier must not be whitespace-only",
		);
	}

	// Keep opaque strings unchanged: only exact dot segments can make a URL
	// constructor normalize a path to a parent directory.
	if (value === "." || value === "..") {
		throw new TrackerIdentifierError(
			"Tracker identifier must not be a dot path segment",
		);
	}

	if (hasControlCharacters(value)) {
		throw new TrackerIdentifierError(
			"Tracker identifier must not contain control characters",
		);
	}

	if (hasUnpairedSurrogate(value)) {
		throw new TrackerIdentifierError(
			"Tracker identifier must not contain unpaired surrogate code units",
		);
	}

	return value;
}

function hasControlCharacters(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
	}
	return false;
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

/** Normalize an opaque identifier and encode it only for a URL path segment. */
export function encodeOpaqueIdentifier(value: unknown): string {
	return encodeURIComponent(normalizeOpaqueIdentifier(value));
}

// Resource modules may use the more explicit Tracker-prefixed spellings.
export const normalizeTrackerIdentifier = normalizeOpaqueIdentifier;
export const encodeTrackerIdentifier = encodeOpaqueIdentifier;
