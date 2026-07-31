import { CliError } from "../errors.ts";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "../tracker/identifiers.ts";
import type {
	BoardIdentifier,
	BuiltClearIssueSprintsRequest,
	BuiltGetSprintRequest,
	BuiltListBoardSprintsRequest,
	BuiltReplaceIssueSprintsRequest,
	SprintMutationIds,
} from "./types.ts";
import { MAX_SPRINTS_LIMIT } from "./types.ts";

export function buildListBoardSprintsRequest(
	boardId: BoardIdentifier,
): BuiltListBoardSprintsRequest {
	const board = normalizeBoardIdentifier(boardId);
	return {
		method: "GET",
		path: `/boards/${encodeURIComponent(board)}/sprints`,
	};
}

export function buildGetSprintRequest(sprintId: string): BuiltGetSprintRequest {
	return {
		method: "GET",
		path: `/sprints/${encodeOpaqueIdentifier(normalizeSprintIdentifier(sprintId))}`,
	};
}

export function buildReplaceIssueSprintsRequest(
	issue: string,
	sprintIds: SprintMutationIds,
): BuiltReplaceIssueSprintsRequest {
	const normalizedIssue = normalizeIssueIdentifier(issue);
	const ids = normalizeSprintIds(sprintIds, false);
	return {
		method: "PATCH",
		path: `/issues/${encodeOpaqueIdentifier(normalizedIssue)}`,
		body: { sprint: ids.map((id) => ({ id })) },
	};
}

export function buildClearIssueSprintsRequest(
	issue: string,
): BuiltClearIssueSprintsRequest {
	return {
		method: "PATCH",
		path: `/issues/${encodeOpaqueIdentifier(normalizeIssueIdentifier(issue))}`,
		body: { sprint: [] },
	};
}

export function normalizeBoardIdentifier(value: unknown): string {
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value) || value < 1) {
			throw invalidArgument(
				"Board ID must be a positive safe integer or opaque string.",
			);
		}
		return String(value);
	}
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError) {
			throw invalidArgument("Board ID is invalid.");
		}
		throw error;
	}
}

export function normalizeSprintIdentifier(value: unknown): string {
	return normalizeOpaque(value, "Sprint ID");
}

export function normalizeIssueIdentifier(value: unknown): string {
	return normalizeOpaque(value, "Issue identifier");
}

export function normalizeSprintLimit(value: unknown): number {
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > MAX_SPRINTS_LIMIT
	) {
		throw invalidArgument("Sprint limit must be an integer from 1 to 1000.");
	}
	return value as number;
}

export function normalizeSprintIds(
	value: unknown,
	allowEmpty = false,
): string[] {
	if (
		!Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Array.prototype
	) {
		throw invalidArgument("Sprint IDs must be a normal array.");
	}
	const captured = captureArrayData(value, "Sprint IDs");
	if (captured.length === 0 && !allowEmpty) {
		throw invalidArgument("At least one sprint ID is required.");
	}
	const result: string[] = [];
	const seen = new Set<string>();
	for (const raw of captured.values) {
		const id = normalizeSprintIdentifier(raw);
		if (seen.has(id)) throw invalidArgument("Sprint IDs must be unique.");
		seen.add(id);
		result.push(id);
	}
	return result;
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
	assertOwnDataDescriptors(value, label);
}

export function rejectUnknownKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	label: string,
): void {
	const accepted = new Set(allowed);
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== "string" || !accepted.has(key)) {
			throw invalidArgument(`Unknown ${label} key.`);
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
		throw invalidArgument(`Property ${key} must be a data property.`);
	}
	return { present: true, value: descriptor.value };
}

function normalizeOpaque(value: unknown, label: string): string {
	try {
		return normalizeOpaqueIdentifier(value);
	} catch (error) {
		if (error instanceof TrackerIdentifierError) {
			throw invalidArgument(`${label} is invalid.`);
		}
		throw error;
	}
}
function captureArrayData(
	value: unknown[],
	label: string,
): { length: number; values: unknown[] } {
	const keys = Reflect.ownKeys(value);
	const descriptors = new Map<PropertyKey, PropertyDescriptor>();
	for (const key of keys) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined) throw invalidArgument(`${label} is invalid.`);
		descriptors.set(key, descriptor);
	}
	const lengthDescriptor = descriptors.get("length");
	if (
		lengthDescriptor === undefined ||
		!("value" in lengthDescriptor) ||
		!Number.isSafeInteger(lengthDescriptor.value) ||
		(lengthDescriptor.value as number) < 0
	)
		throw invalidArgument(`${label} must contain a valid length.`);
	const length = lengthDescriptor.value as number;
	for (const key of keys) {
		if (
			typeof key !== "string" ||
			(key !== "length" &&
				(!/^\d+$/.test(key) ||
					String(Number(key)) !== key ||
					Number(key) >= length))
		)
			throw invalidArgument(
				`${label} must contain only dense data properties.`,
			);
	}
	const values: unknown[] = [];
	for (let index = 0; index < length; index += 1) {
		const descriptor = descriptors.get(String(index));
		if (descriptor === undefined || !("value" in descriptor))
			throw invalidArgument(`${label} must be dense.`);
		values.push(descriptor.value);
	}
	return { length, values };
}

function assertOwnDataDescriptors(value: object, label: string): void {
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor?.get !== undefined || descriptor?.set !== undefined) {
			throw invalidArgument(`${label} properties must be data properties.`);
		}
	}
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
