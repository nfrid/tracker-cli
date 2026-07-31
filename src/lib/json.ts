import type { JsonObject } from "../tracker/schemas.ts";

export function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
