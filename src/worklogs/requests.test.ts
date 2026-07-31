import { describe, expect, test } from "bun:test";
import {
	buildAddWorklogRequest,
	buildDeleteWorklogRequest,
	buildEditWorklogRequest,
	buildListWorklogsRequest,
	buildSearchWorklogsRequest,
	normalizeWorklogDuration,
	normalizeWorklogStart,
} from "./requests.ts";

describe("worklog request builders", () => {
	test("build exact v3 paths and preserve opaque values", () => {
		expect(buildListWorklogsRequest("QUEUE/one")).toEqual({
			method: "GET",
			path: "/issues/QUEUE%2Fone/worklog",
		});
		expect(
			buildAddWorklogRequest("QUEUE/one", {
				start: "2024-02-29T12:34:56.123+03:00",
				duration: "P0Y0M30DT2H10M25S",
				comment: "",
			}),
		).toEqual({
			method: "POST",
			path: "/issues/QUEUE%2Fone/worklog",
			body: {
				start: "2024-02-29T12:34:56.123+03:00",
				duration: "P0Y0M30DT2H10M25S",
				comment: "",
			},
		});
		expect(
			buildEditWorklogRequest("QUEUE/one", "a b", { duration: "P6W" }),
		).toEqual({
			method: "PATCH",
			path: "/issues/QUEUE%2Fone/worklog/a%20b",
			body: { duration: "P6W" },
		});
		expect(buildDeleteWorklogRequest("QUEUE/one", "a b")).toEqual({
			method: "DELETE",
			path: "/issues/QUEUE%2Fone/worklog/a%20b",
		});
	});

	test("accept null-prototype builder inputs without inherited access", () => {
		const add = Object.create(null) as Record<string, unknown>;
		add.start = "2024-01-01T00:00:00Z";
		add.duration = "PT1H";
		expect(buildAddWorklogRequest("I", add as never).body).toEqual({
			start: "2024-01-01T00:00:00Z",
			duration: "PT1H",
		});
		const edit = Object.create(null) as Record<string, unknown>;
		edit.duration = "PT2H";
		expect(buildEditWorklogRequest("I", "1", edit as never).body).toEqual({
			duration: "PT2H",
		});
		const search = Object.create(null) as Record<string, unknown>;
		search.createdBy = "alice";
		const createdAt = Object.create(null) as Record<string, unknown>;
		createdAt.from = "2024-01-01T00:00";
		search.createdAt = createdAt;
		expect(buildSearchWorklogsRequest(search as never).body).toEqual({
			createdBy: "alice",
			createdAt: { from: "2024-01-01T00:00" },
		});
		const custom = Object.create({ duration: "PT1H" }) as Record<
			string,
			unknown
		>;
		expect(() => buildEditWorklogRequest("I", "1", custom as never)).toThrow();
	});

	test("build exact global search body and enforce filters", () => {
		expect(
			buildSearchWorklogsRequest({
				createdBy: "alice",
				createdAt: {
					from: "2024-01-01T00:00",
					to: "2024-01-02T00:00+0000",
				},
			}),
		).toEqual({
			method: "POST",
			path: "/worklog/_search",
			body: {
				createdBy: "alice",
				createdAt: {
					from: "2024-01-01T00:00",
					to: "2024-01-02T00:00+0000",
				},
			},
		});
		expect(() => buildSearchWorklogsRequest({})).toThrow();
		expect(() =>
			buildSearchWorklogsRequest({ from: "2024-01-01T00:00" }),
		).toThrow();
		expect(() =>
			buildSearchWorklogsRequest({
				createdBy: "alice",
				from: "2024-01-02T00:00",
				to: "2024-01-01T00:00",
			}),
		).toThrow();
	});

	test("accept documented duration boundaries and reject zero or malformed forms", () => {
		for (const value of ["P6W", "PT300M", "P5DT20M", "P0Y0M30DT2H10M25S"]) {
			expect(normalizeWorklogDuration(value)).toBe(value);
		}
		for (const value of ["P", "PT", "P0D", "PT0S", "P1W2D", "P1DT", "p1D"]) {
			expect(() => normalizeWorklogDuration(value)).toThrow();
		}
	});

	test("maps opaque identifier failures to safe CliErrors", () => {
		for (const value of ["bad\nissue", "bad\ud800issue"]) {
			try {
				buildListWorklogsRequest(value);
				throw new Error("expected failure");
			} catch (error) {
				expect(error).toMatchObject({
					name: "CliError",
					code: "INVALID_ARGUMENT",
				});
				expect(String((error as Error).message)).not.toContain("bad");
			}
		}
		try {
			buildListWorklogsRequest(" ");
			throw new Error("expected failure");
		} catch (error) {
			expect(error).toMatchObject({
				name: "CliError",
				code: "INVALID_ARGUMENT",
			});
		}
		try {
			buildDeleteWorklogRequest("I", "bad\nrecord");
			throw new Error("expected failure");
		} catch (error) {
			expect(error).toMatchObject({
				name: "CliError",
				code: "INVALID_ARGUMENT",
			});
			expect(String((error as Error).message)).not.toContain("bad");
		}
	});

	test("reject impossible calendar values, controls, surrogates, and accessors", () => {
		expect(normalizeWorklogStart("2024-02-29T00:00:00Z")).toBe(
			"2024-02-29T00:00:00Z",
		);
		for (const value of [
			"2023-02-29T00:00:00Z",
			"2024-01-01T24:00:00Z",
			"2024-01-01T00:00:00+14:30",
			"2024-01-01T00:00:00",
			"2024-01-01T00:00:00\nZ",
			`2024-01-01T00:00:00Z${"\ud800"}`,
		]) {
			expect(() => normalizeWorklogStart(value)).toThrow();
		}
		const accessor = {} as { duration?: string };
		Object.defineProperty(accessor, "duration", {
			get: () => "PT1H",
			enumerable: true,
		});
		expect(() =>
			buildEditWorklogRequest("I", "1", accessor as never),
		).toThrow();
		expect(() =>
			buildEditWorklogRequest("I", "1", {
				duration: "PT1H",
				toJSON: () => ({}),
			} as never),
		).toThrow();
	});
});
