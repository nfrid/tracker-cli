import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { formatIssue } from "./format.ts";
import { getIssue } from "./get-issue.ts";

const config: TrackerConfig = {
	authType: "oauth",
	baseUrl: "https://api.tracker.yandex.net/v2",
	cloudOrgId: undefined,
	orgId: "org-1",
	token: "test-token",
};

const mrComment =
	"Merge request ((https://gitlab.example/group api/17)) **!!(badge)OPENED!!**";

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe("getIssue", () => {
	test("returns filtered fields and infers merge requests from comments", async () => {
		globalThis.fetch = (async (input) => {
			const url = String(input);

			if (url.includes("/comments")) {
				return new Response(
					JSON.stringify([
						{ id: "comment-1", text: mrComment },
						{ id: "comment-2", text: "human update" },
					]),
					{ headers: { "content-type": "application/json" } },
				);
			}

			return new Response(
				JSON.stringify({
					key: "BTB-1",
					summary: "Inspect linked work",
					status: { display: "Open", key: "open" },
				}),
				{ headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch;

		const issue = await getIssue("BTB-1", {
			config,
			fields: ["summary", "mergeRequests"],
		});

		expect(issue).toEqual({
			summary: "Inspect linked work",
			mergeRequests: {
				api: { id: 17, status: "opened" },
			},
		});
	});

	test("filters MR bot comments from visible comments", async () => {
		globalThis.fetch = (async (input) => {
			const url = String(input);

			if (url.includes("/comments")) {
				return new Response(
					JSON.stringify([
						{ id: "comment-1", text: mrComment },
						{
							id: "comment-2",
							text: "human update",
							createdBy: { display: "Grace Hopper", cloudUid: "hidden" },
						},
					]),
					{ headers: { "content-type": "application/json" } },
				);
			}

			return new Response(JSON.stringify({ key: "BTB-1" }), {
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;

		const issue = await getIssue("BTB-1", {
			config,
			fields: ["comments"],
		});

		expect(issue).toEqual({
			comments: [
				{
					id: "comment-2",
					text: "human update",
					createdBy: { display: "Grace Hopper", cloudUid: "hidden" },
				},
			],
		});
	});
});

describe("formatIssue", () => {
	test("formats issue output for human-oriented CLI use", () => {
		expect(
			formatIssue({
				assignee: {
					display: "Ada Lovelace",
					cloudUid: "hidden",
				},
				summary: "Inspect linked work",
			}),
		).toEqual({
			summary: "Inspect linked work",
			assignee: "Ada Lovelace",
		});
	});
});
