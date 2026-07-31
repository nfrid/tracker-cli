import { describe, expect, test } from "bun:test";
import {
	addComment,
	deleteComment,
	editComment,
	listComments,
} from "./client.ts";

type Call = { path: string; options: Record<string, unknown> };

function response(link?: string): Response {
	return new Response(null, {
		headers: link === undefined ? {} : { Link: link },
	});
}

describe("comments service", () => {
	test("follows a relative Link from the actual response URL and stops at limit", async () => {
		const calls: Call[] = [];
		let page = 0;
		const client = {
			baseUrl: "https://tracker.example/v2",
			async request<T>(path: string, options: Record<string, unknown>) {
				calls.push({ path, options });
				page += 1;
				(options.onResponse as ((value: Response) => void) | undefined)?.(
					response(page === 1 ? "<?page=2&perPage=50>; rel=next" : undefined),
				);
				return [{ id: String(page), text: `comment-${page}` }] as T;
			},
		};

		const result = await listComments("ISSUE/1", { client, limit: 2 });
		expect(result).toHaveLength(2);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.path).toBe("/issues/ISSUE%2F1/comments");
		expect(calls[0]?.options).toMatchObject({
			method: "GET",
			version: "v3",
			query: { perPage: 2 },
		});
		expect(calls[1]?.path).toBe(
			"https://tracker.example/v3/issues/ISSUE%2F1/comments?page=2&perPage=50",
		);
	});

	test("rejects a pagination cycle", async () => {
		let page = 0;
		const client = {
			baseUrl: "https://tracker.example/v2",
			async request<T>(_path: string, options: Record<string, unknown>) {
				page += 1;
				(options.onResponse as ((value: Response) => void) | undefined)?.(
					response("</v3/issues/I/comments?page=1>; rel=next"),
				);
				return [{ id: String(page), text: "x" }] as T;
			},
		};
		await expect(listComments("I", { client, limit: 200 })).rejects.toThrow(
			/ cycle detected/,
		);
		expect(page).toBe(2);
	});

	test("uses v3 and never retries mutations", async () => {
		const calls: Call[] = [];
		const client = {
			async request<T>(path: string, options: Record<string, unknown>) {
				calls.push({ path, options });
				return (
					options.method === "DELETE" ? undefined : { id: "C", text: "ok" }
				) as T;
			},
		};
		await addComment("I", { text: "exact", notifyFollowers: true }, { client });
		await editComment("I", "C", { text: "changed" }, { client });
		await deleteComment("I", "C", { client });
		expect(calls.map((call) => call.options.method)).toEqual([
			"POST",
			"PATCH",
			"DELETE",
		]);
		expect(calls.every((call) => call.options.version === "v3")).toBe(true);
		expect(calls.every((call) => call.options.maxRetries === 0)).toBe(true);
		expect(calls[0]?.options).toMatchObject({
			query: { isAddToFollowers: true },
			body: { text: "exact" },
		});
	});
});
