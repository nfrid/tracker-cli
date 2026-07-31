import { describe, expect, test } from "bun:test";
import {
	buildClearIssueSprintsRequest,
	buildGetSprintRequest,
	buildListBoardSprintsRequest,
	buildReplaceIssueSprintsRequest,
	normalizeBoardIdentifier,
} from "./requests.ts";

describe("sprint request builders", () => {
	test("encode opaque IDs and preserve replacement order without mutation", () => {
		const ids = ["3", "2"];
		expect(buildListBoardSprintsRequest("board/x")).toEqual({
			method: "GET",
			path: "/boards/board%2Fx/sprints",
		});
		expect(buildGetSprintRequest("sprint/x")).toEqual({
			method: "GET",
			path: "/sprints/sprint%2Fx",
		});
		expect(buildReplaceIssueSprintsRequest("ISS/1", ids)).toEqual({
			method: "PATCH",
			path: "/issues/ISS%2F1",
			body: { sprint: [{ id: "3" }, { id: "2" }] },
		});
		expect(ids).toEqual(["3", "2"]);
		expect(buildClearIssueSprintsRequest("ISS/1").body).toEqual({ sprint: [] });
	});

	test("accepts positive numeric boards and rejects hostile or duplicate IDs", () => {
		expect(normalizeBoardIdentifier(7)).toBe("7");
		expect(normalizeBoardIdentifier("opaque board")).toBe("opaque board");
		for (const value of [0, -1, 1.5, "", " ", ".", "..", "a\n"])
			expect(() => buildListBoardSprintsRequest(value as never)).toThrow();
		for (const ids of [[], ["3", "3"], ["."], ["a\u0000"]])
			expect(() => buildReplaceIssueSprintsRequest("I", ids)).toThrow();
		expect(() => buildClearIssueSprintsRequest(".")).toThrow();
	});

	test("captures a proxied ID array once and cannot be changed into clear", () => {
		let lengthDescriptors = 0;
		const ids = new Proxy(["3"], {
			ownKeys: (target) => Reflect.ownKeys(target),
			getOwnPropertyDescriptor: (target, key) => {
				if (key === "length") lengthDescriptors += 1;
				if (lengthDescriptors > 1) throw new Error("length changed");
				return Object.getOwnPropertyDescriptor(target, key);
			},
		});
		expect(buildReplaceIssueSprintsRequest("I", ids as never).body).toEqual({
			sprint: [{ id: "3" }],
		});
	});
});
