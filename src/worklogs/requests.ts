import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "../tracker/identifiers.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type {
	AddWorklogInput,
	BuiltAddWorklogRequest,
	BuiltDeleteWorklogRequest,
	BuiltEditWorklogRequest,
	BuiltListWorklogsRequest,
	BuiltSearchWorklogsRequest,
	EditWorklogInput,
	SearchWorklogsInput,
} from "./types.ts";

const MAX_LIMIT = 1_000;
const ISO_DATE_TIME =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2}))?$/;
const ISO_DATE_TIME_WITHOUT_SECONDS =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(Z|[+-]\d{2}:?\d{2})$/;
const ISO_DATE_TIME_NO_ZONE =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?$/;

export type ParsedIsoDateTime = {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	fraction: string;
	offsetMinutes?: number;
};

/** Build the exact v3 issue worklog collection request. */
export function buildListWorklogsRequest(
	issue: string,
): BuiltListWorklogsRequest {
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssueIdentifier(issue))}/worklog`,
	};
}

/** Build the exact v3 global worklog search request. */
export function buildSearchWorklogsRequest(
	input: SearchWorklogsInput,
): BuiltSearchWorklogsRequest {
	const parsed = normalizeSearchInput(input);
	const body: JsonObject = {};
	if (parsed.createdBy !== undefined) body.createdBy = parsed.createdBy;
	if (parsed.from !== undefined || parsed.to !== undefined) {
		body.createdAt = {
			...(parsed.from === undefined ? {} : { from: parsed.from }),
			...(parsed.to === undefined ? {} : { to: parsed.to }),
		};
	}
	return { method: "POST", path: "/worklog/_search", body };
}

/** Build the exact v3 add-worklog request. */
export function buildAddWorklogRequest(
	issue: string,
	input: AddWorklogInput,
): BuiltAddWorklogRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	const values = normalizeWorklogInput(input, true);
	return {
		method: "POST",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/worklog`,
		body: values,
	};
}

/** Build the exact v3 edit-worklog request. */
export function buildEditWorklogRequest(
	issue: string,
	recordId: string,
	input: EditWorklogInput,
): BuiltEditWorklogRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	const normalizedRecord = normalizeWorklogIdentifier(recordId);
	return {
		method: "PATCH",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/worklog/${encodeOpaqueIdentifier(normalizedRecord)}`,
		body: normalizeWorklogInput(input, false),
	};
}

/** Build the exact v3 delete-worklog request. */
export function buildDeleteWorklogRequest(
	issue: string,
	recordId: string,
): BuiltDeleteWorklogRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssueIdentifier(issue))}/worklog/${encodeOpaqueIdentifier(normalizeWorklogIdentifier(recordId))}`,
	};
}

export function normalizeWorklogLimit(value: unknown): number {
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > MAX_LIMIT
	) {
		throw invalidArgument("Worklog limit must be an integer from 1 to 1000.");
	}
	return value as number;
}

/** Normalize a required start timestamp while preserving its original spelling. */
export function normalizeWorklogStart(value: unknown): string {
	return normalizeIsoDateTime(value, true).value;
}

/** Normalize an optional search timestamp while preserving its original spelling. */
export function normalizeWorklogDateTime(value: unknown): string {
	return normalizeIsoDateTime(value, false).value;
}

/** Validate and preserve a positive non-zero ISO-8601 duration. */
export function normalizeWorklogDuration(value: unknown): string {
	assertSafeString(value, "Worklog duration");
	if (!isValidDuration(value)) {
		throw invalidArgument(
			"Worklog duration must be a positive ISO-8601 duration.",
		);
	}
	return value;
}

export function parseWorklogDateTime(
	value: unknown,
	requireTimezone = false,
): ParsedIsoDateTime {
	return normalizeIsoDateTime(value, requireTimezone).parsed;
}

/** Compare two timestamps only when both carry an explicit timezone. */
export function compareWorklogDateTimes(
	from: ParsedIsoDateTime,
	to: ParsedIsoDateTime,
): number | undefined {
	if ((from.offsetMinutes === undefined) !== (to.offsetMinutes === undefined)) {
		return undefined;
	}
	const fromWhole = toWholeSeconds(from);
	const toWhole = toWholeSeconds(to);
	if (fromWhole < toWhole) return -1;
	if (fromWhole > toWhole) return 1;
	return compareFractions(from.fraction, to.fraction);
}

function normalizeSearchInput(input: SearchWorklogsInput): {
	createdBy?: string;
	from?: string;
	to?: string;
} {
	assertPlainDataRecord(input, "Search worklog input");
	rejectUnknownKeys(
		input,
		["createdBy", "from", "to", "createdAt"],
		"Search worklog input",
	);
	const createdBy = readDataProperty(input, "createdBy");
	const from = readDataProperty(input, "from");
	const to = readDataProperty(input, "to");
	const createdAt = readDataProperty(input, "createdAt");
	if (createdAt.present && createdAt.value !== undefined) {
		assertPlainDataRecord(createdAt.value, "Search worklog input.createdAt");
		rejectUnknownKeys(
			createdAt.value,
			["from", "to"],
			"Search worklog input.createdAt",
		);
	}
	const nestedFrom =
		createdAt.present && createdAt.value !== undefined
			? readDataProperty(createdAt.value as Record<string, unknown>, "from")
			: { present: false, value: undefined };
	const nestedTo =
		createdAt.present && createdAt.value !== undefined
			? readDataProperty(createdAt.value as Record<string, unknown>, "to")
			: { present: false, value: undefined };
	if (from.present && nestedFrom.present) {
		throw invalidArgument("from may be supplied only once.");
	}
	if (to.present && nestedTo.present) {
		throw invalidArgument("to may be supplied only once.");
	}
	const createdByValue = createdBy.present ? createdBy.value : undefined;
	if (createdByValue !== undefined) {
		assertSafeString(createdByValue, "createdBy");
		if (createdByValue.trim() === "") {
			throw invalidArgument("createdBy must not be whitespace-only.");
		}
	}
	const fromValue = from.present
		? from.value
		: nestedFrom.present
			? nestedFrom.value
			: undefined;
	const toValue = to.present
		? to.value
		: nestedTo.present
			? nestedTo.value
			: undefined;
	const normalizedFrom =
		fromValue === undefined ? undefined : normalizeWorklogDateTime(fromValue);
	const normalizedTo =
		toValue === undefined ? undefined : normalizeWorklogDateTime(toValue);
	if (
		createdByValue === undefined &&
		normalizedFrom === undefined &&
		normalizedTo === undefined
	) {
		throw invalidArgument("Worklog search requires at least one filter.");
	}
	if (
		(normalizedFrom !== undefined || normalizedTo !== undefined) &&
		createdByValue === undefined
	) {
		throw invalidArgument("Worklog search from/to requires createdBy.");
	}
	if (normalizedFrom !== undefined && normalizedTo !== undefined) {
		const order = compareWorklogDateTimes(
			parseWorklogDateTime(normalizedFrom),
			parseWorklogDateTime(normalizedTo),
		);
		if (order !== undefined && order > 0) {
			throw invalidArgument("Worklog search from must not be after to.");
		}
	}
	return {
		...(createdByValue === undefined ? {} : { createdBy: createdByValue }),
		...(normalizedFrom === undefined ? {} : { from: normalizedFrom }),
		...(normalizedTo === undefined ? {} : { to: normalizedTo }),
	};
}

function normalizeWorklogInput(
	input: unknown,
	includeStart: boolean,
): JsonObject {
	assertPlainDataRecord(
		input,
		includeStart ? "Add worklog input" : "Edit worklog input",
	);
	rejectUnknownKeys(
		input,
		includeStart ? ["start", "duration", "comment"] : ["duration", "comment"],
		includeStart ? "Add worklog input" : "Edit worklog input",
	);
	const start = readDataProperty(input, "start");
	const duration = readDataProperty(input, "duration");
	const comment = readDataProperty(input, "comment");
	const body: JsonObject = {};
	if (includeStart) {
		if (!start.present || start.value === undefined) {
			throw invalidArgument("Worklog start is required.");
		}
		body.start = normalizeWorklogStart(start.value);
	}
	if (!duration.present || duration.value === undefined) {
		throw invalidArgument("Worklog duration is required.");
	}
	body.duration = normalizeWorklogDuration(duration.value);
	if (comment.present && comment.value !== undefined) {
		assertSafeString(comment.value, "Worklog comment", true);
		body.comment = comment.value;
	}
	return body;
}

function normalizeIsoDateTime(
	value: unknown,
	requireTimezone: boolean,
): { value: string; parsed: ParsedIsoDateTime } {
	assertSafeString(value, "Worklog timestamp");
	const match = value.match(ISO_DATE_TIME);
	const noSecondsWithZone = value.match(ISO_DATE_TIME_WITHOUT_SECONDS);
	const noZone = value.match(ISO_DATE_TIME_NO_ZONE);
	let year: string | undefined;
	let month: string | undefined;
	let day: string | undefined;
	let hour: string | undefined;
	let minute: string | undefined;
	let second: string | undefined;
	let fraction: string | undefined;
	let zone: string | undefined;
	if (match) {
		[, year, month, day, hour, minute, second, fraction, zone] = match;
	} else if (noSecondsWithZone) {
		[, year, month, day, hour, minute, zone] = noSecondsWithZone;
		second = "00";
	} else if (noZone) {
		[, year, month, day, hour, minute, second, fraction] = noZone;
	} else {
		throw invalidArgument(
			requireTimezone
				? "Worklog start must be a valid ISO datetime with a timezone."
				: "Worklog timestamp must be a valid ISO datetime.",
		);
	}
	if (requireTimezone && zone === undefined) {
		throw invalidArgument("Worklog start must include a timezone.");
	}
	const numbers = {
		year: Number(year),
		month: Number(month),
		day: Number(day),
		hour: Number(hour),
		minute: Number(minute),
		second: Number(second ?? "00"),
	};
	if (!isCalendarDate(numbers.year, numbers.month, numbers.day)) {
		throw invalidArgument(
			"Worklog timestamp contains an impossible calendar date.",
		);
	}
	if (numbers.hour > 23 || numbers.minute > 59 || numbers.second > 59) {
		throw invalidArgument("Worklog timestamp contains an impossible time.");
	}
	const offsetMinutes = zone === undefined ? undefined : parseOffset(zone);
	return {
		value,
		parsed: {
			...numbers,
			fraction: fraction?.slice(1) ?? "",
			offsetMinutes,
		},
	};
}

function parseOffset(value: string): number {
	if (value === "Z") return 0;
	const sign = value[0] === "-" ? -1 : 1;
	const digits = value.slice(1).replace(":", "");
	const hours = Number(digits.slice(0, 2));
	const minutes = Number(digits.slice(2));
	if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) {
		throw invalidArgument(
			"Worklog timestamp contains an impossible timezone offset.",
		);
	}
	return sign * (hours * 60 + minutes);
}

function isCalendarDate(year: number, month: number, day: number): boolean {
	if (month < 1 || month > 12 || day < 1) return false;
	const days = [
		31,
		isLeapYear(year) ? 29 : 28,
		31,
		30,
		31,
		30,
		31,
		31,
		30,
		31,
		30,
		31,
	];
	return day <= (days[month - 1] ?? 0);
}

function isLeapYear(year: number): boolean {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidDuration(value: string): boolean {
	const weeks = value.match(/^P(\d+)W$/);
	if (weeks) return hasNonZeroDigits(weeks[1] as string);
	const match = value.match(
		/^P(?:(\d+Y)?(\d+M)?(\d+D)?)(?:T(?:(\d+H)?(\d+M)?(\d+(?:\.\d+)?S)?))?$/,
	);
	if (!match) return false;
	const [, years, months, days, hours, minutes, seconds] = match;
	if (
		years === undefined &&
		months === undefined &&
		days === undefined &&
		hours === undefined &&
		minutes === undefined &&
		seconds === undefined
	) {
		return false;
	}
	if (
		(value.includes("T") &&
			hours === undefined &&
			minutes === undefined &&
			seconds === undefined) ||
		(!value.includes("T") && hours !== undefined) // defensive; the grammar already prevents this
	) {
		return false;
	}
	return [years, months, days, hours, minutes, seconds].some(
		(part) => part !== undefined && hasNonZeroDigits(part),
	);
}

function hasNonZeroDigits(value: string): boolean {
	return /[1-9]/.test(value);
}

function normalizeIssueIdentifier(value: unknown): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError) {
			throw invalidArgument("Worklog issue identifier is invalid.");
		}
		throw error;
	}
}

function normalizeWorklogIdentifier(value: unknown): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError) {
			throw invalidArgument("Worklog record identifier is invalid.");
		}
		throw error;
	}
}

function assertSafeString(
	value: unknown,
	label: string,
	allowTextWhitespace = false,
): asserts value is string {
	if (typeof value !== "string")
		throw invalidArgument(`${label} must be a string.`);
	if (hasControlCharacters(value, allowTextWhitespace)) {
		throw invalidArgument(`${label} must not contain control characters.`);
	}
	if (hasUnpairedSurrogate(value)) {
		throw invalidArgument(`${label} must not contain unpaired surrogates.`);
	}
}

export function assertPlainDataRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw invalidArgument(`${label} must be a plain object.`);
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw invalidArgument(`${label} must be a plain object.`);
	}
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidArgument(
				`${label} property ${safeKeyName(key)} must be a data property.`,
			);
		}
	}
}

export function rejectUnknownKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	label: string,
): void {
	const accepted = new Set(allowed);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || !accepted.has(key)) {
			throw invalidArgument(`Unknown ${label} key: ${safeKeyName(key)}.`);
		}
	}
}

export function readDataProperty(
	value: Record<string, unknown>,
	key: string,
): { present: boolean; value?: unknown } {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (descriptor === undefined) return { present: false };
	if (descriptor.get !== undefined || descriptor.set !== undefined) {
		throw invalidArgument(
			`Property ${safeKeyName(key)} must be a data property.`,
		);
	}
	return { present: true, value: descriptor.value };
}

function safeKeyName(key: string | symbol): string {
	const raw = typeof key === "symbol" ? key.toString() : key;
	let result = "";
	for (const character of raw) {
		const code = character.codePointAt(0) ?? 0;
		result +=
			code <= 0x1f || (code >= 0x7f && code <= 0x9f)
				? `\\u${code.toString(16).padStart(4, "0")}`
				: character;
	}
	return result;
}

function hasControlCharacters(
	value: string,
	allowTextWhitespace = false,
): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (
			((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) &&
			(!allowTextWhitespace || ![0x09, 0x0a, 0x0d].includes(code))
		) {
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

function toWholeSeconds(value: ParsedIsoDateTime): bigint {
	const days =
		daysBeforeYear(value.year) + dayOfYear(value.year, value.month, value.day);
	const local =
		BigInt(days) * 86_400n +
		BigInt(value.hour * 3_600 + value.minute * 60 + value.second);
	return local - BigInt(value.offsetMinutes ?? 0) * 60n;
}

function daysBeforeYear(year: number): number {
	const previous = year - 1;
	return (
		365 * previous +
		Math.floor(previous / 4) -
		Math.floor(previous / 100) +
		Math.floor(previous / 400)
	);
}

function dayOfYear(year: number, month: number, day: number): number {
	const days = [
		31,
		isLeapYear(year) ? 29 : 28,
		31,
		30,
		31,
		30,
		31,
		31,
		30,
		31,
		30,
		31,
	];
	let result = day - 1;
	for (let index = 0; index < month - 1; index += 1)
		result += days[index] as number;
	return result;
}

function compareFractions(first: string, second: string): number {
	const length = Math.max(first.length, second.length);
	const left = first.padEnd(length, "0");
	const right = second.padEnd(length, "0");
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
