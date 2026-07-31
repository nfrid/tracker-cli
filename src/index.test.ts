import { describe, expect, test } from "bun:test";
import * as api from "./index.ts";

const establishedFunctionExports = [
	"downloadIssueAttachments",
	"formatIssue",
	"getIssue",
	"getTrackerConfig",
	"loadTrackerEnv",
] as const;

const establishedClassExports = ["TrackerApiError", "TrackerClient"] as const;
const searchFunctionExports = [
	"buildSearchRequest",
	"searchIssues",
	"countIssues",
] as const;

describe("public API", () => {
	test("keeps established function exports available", () => {
		for (const name of establishedFunctionExports) {
			expect(typeof api[name]).toBe("function");
		}
	});

	test("keeps established class exports available", () => {
		for (const name of establishedClassExports) {
			expect(typeof api[name]).toBe("function");
		}
	});

	test("exports the Phase 4 search functions", () => {
		for (const name of searchFunctionExports) {
			expect(typeof api[name]).toBe("function");
		}
	});
});
