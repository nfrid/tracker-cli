import { describe, expect, test } from "bun:test";
import {
	encodeOpaqueIdentifier,
	normalizeOpaqueIdentifier,
	TrackerIdentifierError,
} from "./identifiers.ts";

describe("opaque Tracker identifiers", () => {
	test("preserves strings and encodes only when building a path", () => {
		const identifier = "queue/issue ?#1";
		expect(normalizeOpaqueIdentifier(identifier)).toBe(identifier);
		expect(encodeOpaqueIdentifier(identifier)).toBe("queue%2Fissue%20%3F%231");
	});

	test("rejects whitespace-only, dot segments, and control-containing strings", () => {
		for (const value of [
			"",
			" \t\n",
			"issue\nkey",
			"issue\u0000key",
			".",
			"..",
		]) {
			expect(() => normalizeOpaqueIdentifier(value)).toThrow(
				TrackerIdentifierError,
			);
		}
	});

	test("rejects unpaired surrogate code units before encoding", () => {
		for (const value of [
			"\uD800",
			"\uDC00",
			"left\uD800right",
			"left\uDC00right",
		]) {
			expect(() => normalizeOpaqueIdentifier(value)).toThrow(
				TrackerIdentifierError,
			);
			expect(() => encodeOpaqueIdentifier(value)).toThrow(
				TrackerIdentifierError,
			);
		}
	});

	test("preserves valid non-BMP surrogate pairs", () => {
		const identifier = "issue-😀";
		expect(normalizeOpaqueIdentifier(identifier)).toBe(identifier);
		expect(encodeOpaqueIdentifier(identifier)).toBe("issue-%F0%9F%98%80");
	});

	test("preserves surrounding whitespace without creating traversal", () => {
		const identifier = " .. ";
		expect(normalizeOpaqueIdentifier(identifier)).toBe(identifier);
		expect(encodeOpaqueIdentifier(identifier)).toBe("%20..%20");
		const url = new URL(
			`https://tracker.example/v2/issues/${encodeOpaqueIdentifier(identifier)}`,
		);
		expect(url.pathname).toBe("/v2/issues/%20..%20");
	});

	test("does not invoke prototype coercion", () => {
		const values: unknown[] = [
			new String("issue-1"),
			{ toString: () => "issue-1" },
			Object.create(null),
			42,
			Symbol("issue-1"),
		];

		for (const value of values) {
			expect(() => normalizeOpaqueIdentifier(value)).toThrow(
				TrackerIdentifierError,
			);
		}
	});
});
