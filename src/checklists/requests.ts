import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
} from "../tracker/identifiers.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";
import type { ChecklistItem } from "./schemas.ts";
import type {
	BuiltAddChecklistItemRequest,
	BuiltClearChecklistRequest,
	BuiltDeleteChecklistItemRequest,
	BuiltEditChecklistItemRequest,
	BuiltListChecklistItemsRequest,
	ChecklistEditPlan,
	ChecklistItemInput,
	EditChecklistItemInput,
} from "./types.ts";
import { DEFAULT_CHECKLIST_LIMIT, MAX_CHECKLIST_LIMIT } from "./types.ts";

const DATE_TIME =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const DATE_TIME_WITHOUT_SECONDS =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(Z|[+-]\d{2}:?\d{2})$/;

export function buildListChecklistItemsRequest(
	issue: string,
	input: { limit?: number } = {},
): BuiltListChecklistItemsRequest {
	const normalizedIssue = normalizeIssue(issue);
	assertPlainDataRecord(input, "Checklist list options");
	rejectUnknownKeys(input, ["limit"], "Checklist list options");
	const limit = readData(input, "limit");
	return {
		method: "GET",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/checklistItems`,
		query: {
			perPage: normalizeChecklistLimit(limit.present ? limit.value : undefined),
		},
	};
}

export function buildAddChecklistItemRequest(
	issue: string,
	input: ChecklistItemInput,
): BuiltAddChecklistItemRequest {
	const normalizedIssue = normalizeIssue(issue);
	const body = normalizeChecklistInput(input, true);
	return {
		method: "POST",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/checklistItems`,
		body,
	};
}

/** Build the exact full-array PATCH request. The supplied snapshot is never changed. */
export function buildEditChecklistItemRequest(
	issue: string,
	itemId: string,
	snapshot: readonly ChecklistItem[],
	changes: EditChecklistItemInput,
): BuiltEditChecklistItemRequest {
	const normalizedIssue = normalizeIssue(issue);
	const normalizedItemId = normalizeIssue(itemId);
	const items = cloneAndValidateSnapshot(snapshot);
	const normalizedChanges = normalizeChecklistInput(changes, false);
	let targetIndex = -1;
	for (let index = 0; index < items.length; index += 1) {
		if (items[index]?.id === normalizedItemId) {
			if (targetIndex !== -1)
				throw invalid("Checklist item IDs must be unique.");
			targetIndex = index;
		}
	}
	if (targetIndex === -1)
		throw invalid("Checklist item was not found in the snapshot.");
	const target = items[targetIndex];
	if (target === undefined)
		throw invalid("Checklist item was not found in the snapshot.");
	for (const key of Object.keys(normalizedChanges)) {
		Object.defineProperty(target, key, {
			configurable: true,
			enumerable: true,
			writable: true,
			value: normalizedChanges[key],
		});
	}
	return {
		method: "PATCH",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/checklistItems/${encodeOpaqueIdentifier(normalizedItemId)}`,
		body: items,
	};
}

export function buildDeleteChecklistItemRequest(
	issue: string,
	itemId: string,
): BuiltDeleteChecklistItemRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssue(issue))}/checklistItems/${encodeOpaqueIdentifier(normalizeIssue(itemId))}`,
	};
}

export function buildClearChecklistRequest(
	issue: string,
): BuiltClearChecklistRequest {
	return {
		method: "DELETE",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssue(issue))}/checklistItems`,
	};
}

/** Describe the GET then full-array PATCH needed when no edit snapshot is available. */
export function buildEditChecklistPlan(
	issue: string,
	itemId: string,
	changes: EditChecklistItemInput,
): ChecklistEditPlan {
	const normalizedIssue = normalizeIssue(issue);
	const normalizedItemId = normalizeIssue(itemId);
	const normalizedChanges = normalizeChecklistInput(
		changes,
		false,
	) as EditChecklistItemInput;
	return {
		operation: "edit",
		get: buildListChecklistItemsRequest(normalizedIssue, {
			limit: MAX_CHECKLIST_LIMIT,
		}),
		patch: {
			method: "PATCH",
			path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}/checklistItems/${encodeOpaqueIdentifier(normalizedItemId)}`,
			transform: {
				kind: "replace-checklist-item",
				targetId: normalizedItemId,
				changes: normalizedChanges,
				preserveUnknownFields: true,
				preserveOrder: true,
				maxItems: MAX_CHECKLIST_LIMIT,
			},
		},
	};
}

export function normalizeChecklistLimit(value: unknown): number {
	if (
		value !== undefined &&
		(!Number.isSafeInteger(value) ||
			(value as number) < 1 ||
			(value as number) > MAX_CHECKLIST_LIMIT)
	) {
		throw invalid("Checklist limit must be an integer from 1 to 1000.");
	}
	return value === undefined ? DEFAULT_CHECKLIST_LIMIT : (value as number);
}

export function normalizeChecklistText(value: unknown): string {
	if (typeof value !== "string" || value.length === 0 || !isSafeText(value)) {
		throw invalid("Checklist text must be a non-empty safe string.");
	}
	return value;
}

export function normalizeChecklistDate(value: unknown): string {
	if (typeof value !== "string" || !isValidDateTime(value)) {
		throw invalid(
			"Checklist deadline date must be a valid calendar datetime with a timezone.",
		);
	}
	return value;
}

function normalizeChecklistInput(input: unknown, requireText: true): JsonObject;
function normalizeChecklistInput(
	input: unknown,
	requireText: false,
): JsonObject;
function normalizeChecklistInput(
	input: unknown,
	requireText: boolean,
): JsonObject {
	assertPlainDataRecord(input, "Checklist item input");
	rejectUnknownKeys(
		input,
		["text", "checked", "assignee", "deadline"],
		"Checklist item input",
	);
	const body: JsonObject = {};
	const text = readData(input, "text");
	if (requireText || text.present)
		body.text = normalizeChecklistText(text.present ? text.value : undefined);
	const checked = readData(input, "checked");
	if (checked.present) {
		if (typeof checked.value !== "boolean")
			throw invalid("Checklist checked must be a boolean.");
		body.checked = checked.value;
	}
	const assignee = readData(input, "assignee");
	if (assignee.present)
		body.assignee = normalizeSafeNonEmptyString(
			assignee.value,
			"Checklist assignee",
		);
	const deadline = readData(input, "deadline");
	if (deadline.present) body.deadline = normalizeDeadline(deadline.value);
	if (!requireText && Object.keys(body).length === 0)
		throw invalid("Checklist edit requires at least one change.");
	return body;
}

function normalizeDeadline(value: unknown): JsonObject {
	assertPlainDataRecord(value, "Checklist deadline");
	rejectUnknownKeys(value, ["date", "deadlineType"], "Checklist deadline");
	const date = readData(value, "date");
	const kind = readData(value, "deadlineType");
	if (!date.present || !kind.present)
		throw invalid(
			"Checklist deadline requires date and deadlineType together.",
		);
	const deadlineType = kind.value;
	if (deadlineType !== "date" && deadlineType !== "quarter")
		throw invalid("Checklist deadlineType must be date or quarter.");
	return { date: normalizeChecklistDate(date.value), deadlineType };
}

function cloneAndValidateSnapshot(snapshot: unknown): ChecklistItem[] {
	if (
		!Array.isArray(snapshot) ||
		Object.getPrototypeOf(snapshot) !== Array.prototype
	) {
		throw invalid("Checklist snapshot must be a normal array.");
	}
	assertOwnDataArray(snapshot, "Checklist snapshot");
	if (snapshot.length > MAX_CHECKLIST_LIMIT)
		throw invalid("Checklist snapshot cannot contain more than 1000 items.");
	const active = new WeakSet<object>();
	const cloned = cloneJson(snapshot, active, "Checklist snapshot") as unknown[];
	const result: ChecklistItem[] = [];
	const ids = new Set<string>();
	for (const value of cloned) {
		if (!isRecord(value))
			throw invalid("Checklist snapshot items must be objects.");
		const item = value as Record<string, unknown>;
		if (
			typeof item.id !== "string" ||
			typeof item.text !== "string" ||
			typeof item.checked !== "boolean"
		) {
			throw invalid(
				"Checklist snapshot items require string id/text and boolean checked.",
			);
		}
		if (ids.has(item.id)) throw invalid("Checklist item IDs must be unique.");
		ids.add(item.id);
		result.push(item as ChecklistItem);
	}
	return result;
}

function cloneJson(
	value: unknown,
	active: WeakSet<object>,
	label: string,
): JsonValue {
	if (value === null) return null;
	if (typeof value === "string") {
		if (!isSafeString(value))
			throw invalid(`${label} contains unsafe string data.`);
		return value;
	}
	if (typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value))
			throw invalid(`${label} contains a non-finite number.`);
		return value;
	}
	if (typeof value !== "object")
		throw invalid(`${label} contains unsupported data.`);
	if (active.has(value)) throw invalid(`${label} must not contain cycles.`);
	active.add(value);
	try {
		if (Array.isArray(value)) {
			if (Object.getPrototypeOf(value) !== Array.prototype)
				throw invalid(`${label} arrays must be normal arrays.`);
			assertOwnDataArray(value, label);
			const result: JsonValue[] = [];
			for (let index = 0; index < value.length; index += 1) {
				const descriptor = Object.getOwnPropertyDescriptor(
					value,
					String(index),
				);
				if (descriptor === undefined)
					throw invalid(`${label} arrays must be dense.`);
				result.push(cloneJson(descriptor.value, active, label));
			}
			return result;
		}
		if (!isRecord(value))
			throw invalid(`${label} objects must be plain objects.`);
		const result = Object.create(null) as Record<string, JsonValue>;
		for (const key of Reflect.ownKeys(value)) {
			if (typeof key !== "string")
				throw invalid(`${label} must not contain symbol properties.`);
			if (key === "toJSON")
				throw invalid(`${label} must not contain toJSON properties.`);
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
				throw invalid(`${label} must contain own data properties.`);
			result[key] = cloneJson(descriptor.value, active, label);
		}
		return result;
	} finally {
		active.delete(value);
	}
}

function assertOwnDataArray(value: unknown[], label: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(value, "length");
	if (
		descriptor === undefined ||
		!Object.hasOwn(descriptor, "value") ||
		descriptor.value !== value.length
	)
		throw invalid(`${label} must have a valid length.`);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key === "symbol")
			throw invalid(`${label} must not contain symbol properties.`);
		if (
			key !== "length" &&
			(!/^\d+$/.test(key) ||
				String(Number(key)) !== key ||
				Number(key) >= value.length)
		)
			throw invalid(`${label} has an unsupported property.`);
		const item = Object.getOwnPropertyDescriptor(value, key);
		if (item === undefined || !Object.hasOwn(item, "value"))
			throw invalid(`${label} must contain own data properties.`);
	}
}

function normalizeSafeNonEmptyString(value: unknown, label: string): string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.trim() === "" ||
		!isSafeScalarString(value)
	)
		throw invalid(`${label} must be a non-empty safe string.`);
	return value;
}
function normalizeIssue(value: unknown): string {
	return normalizeOpaqueIdentifier(value);
}
function isRecord(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}
function assertPlainDataRecord(
	value: unknown,
	label: string,
): asserts value is Record<string, unknown> {
	if (!isRecord(value)) throw invalid(`${label} must be a plain object.`);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string")
			throw invalid(`${label} must not contain symbol properties.`);
		if (key === "toJSON")
			throw invalid(`${label} must not contain toJSON properties.`);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			throw invalid(`${label} must contain own data properties.`);
	}
}
function rejectUnknownKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	label: string,
): void {
	const accepted = new Set(allowed);
	for (const key of Reflect.ownKeys(value))
		if (typeof key !== "string" || !accepted.has(key))
			throw invalid(`Unknown ${label} key: ${String(key)}.`);
}
function readData(
	value: Record<string, unknown>,
	key: string,
): { present: boolean; value?: unknown } {
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	if (descriptor === undefined) return { present: false };
	if (!Object.hasOwn(descriptor, "value"))
		throw invalid(`Checklist input property ${key} must be a data property.`);
	return { present: true, value: descriptor.value };
}
function isSafeString(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
			index += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) return false;
	}
	return true;
}
function isSafeScalarString(value: string): boolean {
	if (!isSafeString(value)) return false;
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
	}
	return true;
}
function isSafeText(value: string): boolean {
	if (!isSafeString(value)) return false;
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (
			(code < 0x20 && code !== 9 && code !== 10 && code !== 13) ||
			(code >= 0x7f && code <= 0x9f)
		)
			return false;
	}
	return true;
}
function isValidDateTime(value: string): boolean {
	if (!isSafeString(value)) return false;
	let year: string;
	let month: string;
	let day: string;
	let hour: string;
	let minute: string;
	let second: string | undefined;
	let zone: string;
	const full = value.match(DATE_TIME);
	if (full) {
		year = full[1] as string;
		month = full[2] as string;
		day = full[3] as string;
		hour = full[4] as string;
		minute = full[5] as string;
		second = full[6] as string;
		zone = full[8] as string;
	} else {
		const short = value.match(DATE_TIME_WITHOUT_SECONDS);
		if (!short) return false;
		year = short[1] as string;
		month = short[2] as string;
		day = short[3] as string;
		hour = short[4] as string;
		minute = short[5] as string;
		zone = short[6] as string;
	}
	const y = Number(year);
	const m = Number(month);
	const d = Number(day);
	const h = Number(hour);
	const min = Number(minute);
	const sec = Number(second ?? "0");
	if (
		!Number.isInteger(y) ||
		!Number.isInteger(m) ||
		!Number.isInteger(d) ||
		!Number.isInteger(h) ||
		!Number.isInteger(min) ||
		!Number.isInteger(sec) ||
		!isCalendarDate(y, m, d) ||
		h > 23 ||
		min > 59 ||
		sec > 59
	)
		return false;
	if (zone === "Z") return true;
	const digits = zone.slice(1).replace(":", "");
	const oh = Number(digits.slice(0, 2));
	const om = Number(digits.slice(2));
	return oh <= 14 && om <= 59 && !(oh === 14 && om !== 0);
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
function invalid(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
