import type { TrackerApiVersion } from "./request.ts";

export const DEFAULT_PAGINATION_PAGE_SIZE = 100;
export const DEFAULT_PAGINATION_SAFETY_CAP = 100;

export class TrackerPaginationError extends Error {
	override readonly name = "TrackerPaginationError";
}

export type TrackerPaginationOptions = {
	/** Maximum number of returned items. Omit to use the safety cap only. */
	limit?: number;
	/** Maximum number of callback pages, regardless of the returned item count. */
	safetyCap?: number;
	/** Requested page size passed to each callback. */
	pageSize?: number;
};

export type TrackerLinkOptions = {
	baseUrl: string | URL;
	version?: TrackerApiVersion;
	/** Actual URL of the collection response, when relative links need it. */
	currentUrl?: string | URL;
	/** Permit encoded `/` inside opaque resource identifiers. */
	allowEncodedPathSeparators?: boolean;
};

/** The first next link with rel=next in an RFC 8288-style Link header. */
export function parseLinkHeader(value: string): string | undefined {
	for (const member of splitLinkHeader(value)) {
		const match = /^<([^>]*)>(.*)$/.exec(member.trim());
		if (!match) {
			throw new TrackerPaginationError("Malformed Tracker Link header");
		}

		const parameters = match[2] ?? "";
		const rel = /(?:^|;)\s*rel\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;\s]+))/i.exec(
			parameters,
		);
		if (rel === null) continue;
		const relationValue = (rel[1] ?? rel[2] ?? "").replace(/\\(.)/g, "$1");
		const relations = relationValue
			.split(/\s+/)
			.map((item) => item.toLowerCase());
		if (relations.includes("next")) return match[1];
	}

	return undefined;
}

/**
 * Resolve and validate a Tracker next link. The result is safe to hand to a
 * resource callback: it cannot cross the configured origin or version path.
 * Invalid and cross-origin links throw rather than being silently fetched.
 */
export function parseNextLink(
	link: string | URL,
	options: TrackerLinkOptions,
	version?: TrackerApiVersion,
): URL | undefined {
	if (typeof link !== "string" && !(link instanceof URL)) {
		throw new TrackerPaginationError("Malformed Tracker next link");
	}
	const raw = link instanceof URL ? link.href : link;
	if (raw.trim() === "") {
		throw new TrackerPaginationError("Tracker next link must not be empty");
	}

	const target = raw.trim().startsWith("<") ? parseLinkHeader(raw) : raw;
	if (target === undefined) return undefined;

	let base: URL;
	try {
		validateRawReferencePath(
			options.baseUrl instanceof URL ? options.baseUrl.href : options.baseUrl,
		);
		base = new URL(options.baseUrl);
	} catch (error) {
		if (error instanceof TrackerPaginationError) throw error;
		throw new TrackerPaginationError("Tracker pagination base URL is invalid");
	}

	const root = trackerVersionRoot(base, version ?? options.version);
	validateEncodedPath(root);
	const currentUrl =
		options.currentUrl === undefined
			? undefined
			: validateTrackerUrl(
					options.currentUrl,
					base,
					root,
					options.allowEncodedPathSeparators,
				);

	try {
		validateRawReferencePath(target, options.allowEncodedPathSeparators);
	} catch (error) {
		if (error instanceof TrackerPaginationError) throw error;
		throw new TrackerPaginationError("Malformed Tracker next link");
	}

	const isAbsoluteReference =
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith("//");
	if (
		currentUrl === undefined &&
		!isAbsoluteReference &&
		!target.startsWith("/")
	) {
		throw new TrackerPaginationError(
			"A current response URL is required for a relative Tracker next link",
		);
	}

	let resolved: URL;
	try {
		resolved = new URL(
			target,
			currentUrl ?? `${base.origin}${root === "/" ? "/" : `${root}/`}`,
		);
	} catch {
		throw new TrackerPaginationError("Malformed Tracker next link");
	}

	return validateTrackerUrl(
		resolved,
		base,
		root,
		options.allowEncodedPathSeparators,
	);
}

/** Strictly parse a next relation from a Link header. */
export function parseTrackerNextLink(
	linkHeader: string,
	options: TrackerLinkOptions,
	version?: TrackerApiVersion,
): URL | undefined {
	const target = parseLinkHeader(linkHeader);
	return target === undefined
		? undefined
		: parseNextLink(target, options, version);
}

export function readNextLink(
	headers: Headers | { get(name: string): string | null },
	options: TrackerLinkOptions,
): URL | undefined {
	const value = headers.get("link") ?? headers.get("Link");
	return value === null ? undefined : parseTrackerNextLink(value, options);
}

export type CursorPage<T> = {
	items: readonly T[];
	nextCursor?: string | null;
};

export type CursorPageRequest = {
	cursor?: string;
	page: number;
	limit: number;
};

export type CursorPageLoader<T> = (
	request: CursorPageRequest,
) => Promise<CursorPage<T>>;

export type CursorPaginationOptions = TrackerPaginationOptions & {
	initialCursor?: string;
};

/** Reject malformed cursor values without changing their opaque contents. */
export function normalizeCursor(value: unknown): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw new TrackerPaginationError(
			"Tracker cursor must be a non-empty string",
		);
	}
	if (hasControlCharacters(value)) {
		throw new TrackerPaginationError(
			"Tracker cursor must not contain control characters",
		);
	}
	return value;
}

/**
 * Run a cursor-based page callback without performing any network operation by
 * itself. The callback owns fetching and cursor query encoding.
 */
export async function paginateCursor<T>(
	loadPage: CursorPageLoader<T>,
	options: CursorPaginationOptions = {},
): Promise<T[]> {
	const settings = normalizePaginationOptions(options);
	if (settings.limit === 0) return [];

	let cursor = options.initialCursor;
	if (cursor !== undefined) cursor = normalizeCursor(cursor);
	const seenCursors = new Set<string>();
	if (cursor !== undefined) seenCursors.add(cursor);
	const items: T[] = [];

	for (let page = 0; page < settings.safetyCap; page += 1) {
		const remaining =
			settings.limit === undefined
				? settings.pageSize
				: Math.min(settings.pageSize, settings.limit - items.length);
		if (remaining <= 0) break;

		const result = await loadPage({ cursor, page, limit: remaining });
		if (!Array.isArray(result.items)) {
			throw new TrackerPaginationError(
				"Tracker pagination items must be an array",
			);
		}
		items.push(...result.items.slice(0, remaining));
		if (settings.limit !== undefined && items.length >= settings.limit) break;

		if (result.nextCursor === null || result.nextCursor === undefined) break;
		const nextCursor = normalizeCursor(result.nextCursor);
		if (seenCursors.has(nextCursor)) {
			throw new TrackerPaginationError(
				"Tracker cursor pagination cycle detected",
			);
		}
		seenCursors.add(nextCursor);
		cursor = nextCursor;
	}

	return items;
}

export type LinkPage<T> = {
	items: readonly T[];
	next?: string | URL | null;
	/** Actual response URL used to resolve this page's next link. */
	url?: string | URL;
};

export type LinkPageRequest = {
	/** Validated next URL for this request, omitted for the first page. */
	next?: URL;
	/** Actual URL of the current response/request, when known. */
	currentUrl?: URL;
	page: number;
	limit: number;
};

export type LinkPageLoader<T> = (
	request: LinkPageRequest,
) => Promise<LinkPage<T>>;

export type LinkPaginationOptions = TrackerPaginationOptions &
	TrackerLinkOptions;

/** Paginate validated Tracker Link relations through a resource callback. */
export async function paginateLinks<T>(
	loadPage: LinkPageLoader<T>,
	options: LinkPaginationOptions,
): Promise<T[]> {
	const settings = normalizePaginationOptions(options);
	if (settings.limit === 0) return [];

	const items: T[] = [];
	let next: URL | undefined;
	let currentUrl: URL | undefined;
	if (options.currentUrl !== undefined) {
		let base: URL;
		try {
			validateRawReferencePath(
				options.baseUrl instanceof URL ? options.baseUrl.href : options.baseUrl,
			);
			base = new URL(options.baseUrl);
		} catch (error) {
			if (error instanceof TrackerPaginationError) throw error;
			throw new TrackerPaginationError(
				"Tracker pagination base URL is invalid",
			);
		}
		const root = trackerVersionRoot(base, options.version);
		validateEncodedPath(root);
		currentUrl = validateTrackerUrl(
			options.currentUrl,
			base,
			root,
			options.allowEncodedPathSeparators,
		);
	}
	const seenLinks = new Set<string>();

	for (let page = 0; page < settings.safetyCap; page += 1) {
		const remaining =
			settings.limit === undefined
				? settings.pageSize
				: Math.min(settings.pageSize, settings.limit - items.length);
		if (remaining <= 0) break;

		const result = await loadPage({
			next,
			currentUrl,
			page,
			limit: remaining,
		});
		if (!Array.isArray(result.items)) {
			throw new TrackerPaginationError(
				"Tracker pagination items must be an array",
			);
		}
		items.push(...result.items.slice(0, remaining));
		const responseUrl =
			result.url === undefined
				? currentUrl
				: (() => {
						const base = new URL(options.baseUrl);
						const root = trackerVersionRoot(base, options.version);
						return validateTrackerUrl(
							result.url as string | URL,
							base,
							root,
							options.allowEncodedPathSeparators,
						);
					})();
		if (settings.limit !== undefined && items.length >= settings.limit) break;
		if (result.next === null || result.next === undefined) break;

		const resolved = parseNextLink(result.next, {
			...options,
			currentUrl: responseUrl,
		});
		if (resolved === undefined) break;
		if (seenLinks.has(resolved.href)) {
			throw new TrackerPaginationError(
				"Tracker Link pagination cycle detected",
			);
		}
		seenLinks.add(resolved.href);
		next = resolved;
		currentUrl = resolved;
	}

	return items;
}

// A short generic spelling is useful to resource modules while the explicit
// variants remain available for callers that want to document the mechanism.
export const paginate = paginateCursor;
export const paginateTrackerLinks = paginateLinks;

function normalizePaginationOptions(options: TrackerPaginationOptions): {
	limit: number | undefined;
	pageSize: number;
	safetyCap: number;
} {
	const limit = normalizePositiveOrZero(options.limit, "limit");
	const pageSize =
		normalizePositiveOrZero(options.pageSize, "pageSize") ??
		DEFAULT_PAGINATION_PAGE_SIZE;
	if (pageSize === 0) {
		throw new TrackerPaginationError(
			"Tracker pagination pageSize must be positive",
		);
	}
	const safetyCap =
		normalizePositiveOrZero(options.safetyCap, "safetyCap") ??
		DEFAULT_PAGINATION_SAFETY_CAP;
	if (safetyCap === 0) {
		throw new TrackerPaginationError(
			"Tracker pagination safetyCap must be positive",
		);
	}
	return { limit, pageSize, safetyCap };
}

function normalizePositiveOrZero(
	value: number | undefined,
	name: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new TrackerPaginationError(`Tracker pagination ${name} is invalid`);
	}
	return value;
}

function trackerVersionRoot(
	base: URL,
	version: TrackerApiVersion | undefined,
): string {
	const pathname =
		base.pathname.endsWith("/") && base.pathname !== "/"
			? base.pathname.slice(0, -1)
			: base.pathname;
	if (version === undefined) return pathname;
	const trailingVersion = /\/v\d+$/i;
	if (trailingVersion.test(pathname))
		return pathname.replace(trailingVersion, `/${version}`);
	return `${pathname === "/" ? "" : pathname}/${version}`;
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

function isPathWithinRoot(pathname: string, root: string): boolean {
	if (root === "/") return true;
	return pathname === root || pathname.startsWith(`${root}/`);
}

function validateTrackerUrl(
	value: string | URL,
	base: URL,
	root: string,
	allowEncodedPathSeparators = false,
): URL {
	const raw = value instanceof URL ? value.href : value;
	try {
		validateRawReferencePath(raw, allowEncodedPathSeparators);
	} catch (error) {
		if (error instanceof TrackerPaginationError) throw error;
		throw new TrackerPaginationError("Malformed Tracker response URL");
	}

	let candidate: URL;
	try {
		candidate = new URL(value);
	} catch {
		throw new TrackerPaginationError("Malformed Tracker response URL");
	}
	if (
		(candidate.protocol !== "http:" && candidate.protocol !== "https:") ||
		candidate.origin !== base.origin ||
		candidate.username !== "" ||
		candidate.password !== "" ||
		!isPathWithinRoot(candidate.pathname, root)
	) {
		throw new TrackerPaginationError(
			"Tracker response URL is outside the configured Tracker path",
		);
	}
	return candidate;
}

function validateRawReferencePath(
	reference: string,
	allowEncodedPathSeparators = false,
): void {
	validateEncodedPath(extractRawPath(reference), allowEncodedPathSeparators);
}

function validateEncodedPath(
	path: string,
	allowEncodedPathSeparators = false,
): void {
	for (let index = 0; index < path.length; index += 1) {
		if (path[index] !== "%") continue;
		if (!isHexDigit(path[index + 1]) || !isHexDigit(path[index + 2])) {
			throw new TrackerPaginationError("Malformed percent encoding in path");
		}
		index += 2;
	}

	for (const segment of path.split("/")) {
		validateEncodedSegment(segment, allowEncodedPathSeparators);
	}
}

function validateEncodedSegment(
	segment: string,
	allowEncodedPathSeparators: boolean,
): void {
	let decoded = segment;
	for (let depth = 0; depth < 8; depth += 1) {
		let next: string;
		try {
			next = decodeURIComponent(decoded);
		} catch {
			throw new TrackerPaginationError("Malformed percent encoding in path");
		}
		if (next === decoded) break;
		decoded = next;
		if (hasUnsafeDecodedSegment(decoded, allowEncodedPathSeparators)) {
			throw new TrackerPaginationError(
				"Tracker path contains an unsafe encoded segment",
			);
		}
	}

	// Do not let an arbitrarily nested %25 encoding hide a traversal token from
	// the bounded decoder. Such a token is rejected rather than fetched.
	if (/%(?:25)*(?:2e|2f|5c)/i.test(decoded)) {
		throw new TrackerPaginationError(
			"Tracker path contains an unsafe encoded segment",
		);
	}
	if (hasUnsafeDecodedSegment(decoded, allowEncodedPathSeparators)) {
		throw new TrackerPaginationError(
			"Tracker path contains an unsafe encoded segment",
		);
	}
}

function hasUnsafeDecodedSegment(
	decoded: string,
	allowEncodedPathSeparators: boolean,
): boolean {
	if (decoded.includes("\\")) return true;
	if (!allowEncodedPathSeparators && decoded.includes("/")) return true;
	if (decoded === "." || decoded === "..") return true;
	if (allowEncodedPathSeparators) {
		if (decoded.split("/").some((part) => part === "." || part === "..")) {
			return true;
		}
	}
	return false;
}

function extractRawPath(reference: string): string {
	let pathStart = 0;
	const hierarchicalScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.exec(reference);
	if (hierarchicalScheme) {
		pathStart = hierarchicalScheme[0].length;
	} else if (reference.startsWith("//")) {
		pathStart = 2;
	}

	if (pathStart > 0) {
		const authorityEnd = findFirst(reference, pathStart, ["/", "?", "#"]);
		pathStart = authorityEnd === -1 ? reference.length : authorityEnd;
	}
	const pathEnd = findFirst(reference, pathStart, ["?", "#"]);
	return reference.slice(
		pathStart,
		pathEnd === -1 ? reference.length : pathEnd,
	);
}

function findFirst(value: string, start: number, characters: string[]): number {
	for (let index = start; index < value.length; index += 1) {
		if (characters.includes(value[index] ?? "")) return index;
	}
	return -1;
}

function isHexDigit(value: string | undefined): boolean {
	return value !== undefined && /^[0-9a-f]$/i.test(value);
}

function splitLinkHeader(value: string): string[] {
	const members: string[] = [];
	let start = 0;
	let inAngle = false;
	let inQuotes = false;
	let escaped = false;

	for (let index = 0; index < value.length; index += 1) {
		const character = value[index];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (inQuotes && character === "\\") {
			escaped = true;
			continue;
		}
		if (inQuotes) {
			if (character === '"') inQuotes = false;
			continue;
		}
		if (inAngle) {
			if (character === "<") {
				throw new TrackerPaginationError("Malformed Tracker Link header");
			}
			if (character === ">") inAngle = false;
			continue;
		}
		if (character === "<") {
			inAngle = true;
			continue;
		}
		if (character === ">") {
			throw new TrackerPaginationError("Malformed Tracker Link header");
		}
		if (character === '"') {
			inQuotes = true;
			continue;
		}
		if (character === ",") {
			members.push(value.slice(start, index));
			start = index + 1;
		}
	}

	if (inAngle || inQuotes || escaped) {
		throw new TrackerPaginationError("Malformed Tracker Link header");
	}
	members.push(value.slice(start));
	return members.filter((member) => member.trim() !== "");
}
