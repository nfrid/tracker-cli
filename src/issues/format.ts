import { isJsonObject } from "../lib/json.ts";
import type { JsonObject, JsonValue } from "../tracker/schemas.ts";

export function formatIssue(issue: JsonObject): JsonValue {
	return formatObject(issue, undefined);
}

function formatValue(
	value: JsonValue,
	fieldName: string | undefined,
): JsonValue {
	if (Array.isArray(value)) {
		return value.map((item) => formatValue(item, fieldName));
	}

	if (isJsonObject(value)) {
		if (isUserReference(value)) {
			return value.display;
		}

		return formatObject(value, fieldName);
	}

	return value;
}

function formatObject(
	object: JsonObject,
	fieldName: string | undefined,
): JsonValue {
	if (fieldName === "comments") {
		return pickObjectFields(object, [
			"id",
			"text",
			"createdBy",
			"createdAt",
			"updatedAt",
		]);
	}

	if (fieldName === "checklistItems") {
		return pickObjectFields(object, ["text", "checked"]);
	}

	if (isTrackerReference(object)) {
		return object.display;
	}

	const formatted: JsonObject = {};

	for (const [key, value] of Object.entries(object)) {
		if (shouldDropField(key)) {
			continue;
		}

		formatted[key] = formatValue(value, key);
	}

	return formatted;
}

function pickObjectFields(object: JsonObject, fields: string[]): JsonObject {
	const picked: JsonObject = {};

	for (const field of fields) {
		const value = object[field];

		if (value !== undefined) {
			picked[field] = formatValue(value, field);
		}
	}

	return picked;
}

function isTrackerReference(
	object: JsonObject,
): object is JsonObject & { display: string } {
	return typeof object.display === "string";
}

function isUserReference(
	object: JsonObject,
): object is JsonObject & { display: string } {
	return (
		typeof object.display === "string" &&
		("cloudUid" in object || "passportUid" in object)
	);
}

function shouldDropField(fieldName: string): boolean {
	return ["self", "cloudUid", "passportUid", "textHtml"].includes(fieldName);
}
