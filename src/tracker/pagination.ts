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
};

/** The first next link with rel=next in an RFC 8288-style Link header. */
export function parseLinkHeader(value: string): string | undefined {
	for (const member of splitLinkHeader(value)) {
		const match = /^<([^>]*)>(.*)$/.exec(member.trim());
		if (!match) {
			throw new TrackerPaginationError("Malformed Tracker Link header");
		}

		const parameters = match[2] ?? "";
		const rel = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(parameters);
		if (rel === null) continue;
		const relations = (rel[1] ?? rel[2] ?? "")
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
		base = new URL(options.baseUrl);
	} catch {
		throw new TrackerPaginationError("Tracker pagination base URL is invalid");
	}

	const root = trackerVersionRoot(base, version ?? options.version);
	let resolved: URL;
	try {
		resolved = new URL(target, `${base.origin}${root}/`);
	} catch {
		throw new TrackerPaginationError("Malformed Tracker next link");
	}

	if (
		(resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
		resolved.origin !== base.origin ||
		resolved.username !== "" ||
		resolved.password !== "" ||
		!isPathWithinRoot(resolved.pathname, root)
	) {
		throw new TrackerPaginationError(
			"Tracker next link is outside the configured Tracker path",
		);
	}

	return resolved;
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
};

export type LinkPageRequest = {
	next?: URL;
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
	const seenLinks = new Set<string>();

	for (let page = 0; page < settings.safetyCap; page += 1) {
		const remaining =
			settings.limit === undefined
				? settings.pageSize
				: Math.min(settings.pageSize, settings.limit - items.length);
		if (remaining <= 0) break;

		const result = await loadPage({ next, page, limit: remaining });
		if (!Array.isArray(result.items)) {
			throw new TrackerPaginationError(
				"Tracker pagination items must be an array",
			);
		}
		items.push(...result.items.slice(0, remaining));
		if (settings.limit !== undefined && items.length >= settings.limit) break;
		if (result.next === null || result.next === undefined) break;

		const resolved = parseNextLink(result.next, options);
		if (resolved === undefined) break;
		if (seenLinks.has(resolved.href)) {
			throw new TrackerPaginationError(
				"Tracker Link pagination cycle detected",
			);
		}
		seenLinks.add(resolved.href);
		next = resolved;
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

function splitLinkHeader(value: string): string[] {
	const members: string[] = [];
	let start = 0;
	let inQuotes = false;
	for (let index = 0; index < value.length; index += 1) {
		const character = value[index];
		if (character === '"') inQuotes = !inQuotes;
		if (character === "," && !inQuotes) {
			members.push(value.slice(start, index));
			start = index + 1;
		}
	}
	if (inQuotes)
		throw new TrackerPaginationError("Malformed Tracker Link header");
	members.push(value.slice(start));
	return members.filter((member) => member.trim() !== "");
}
