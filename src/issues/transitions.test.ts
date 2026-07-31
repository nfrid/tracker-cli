import { describe, expect, test } from "bun:test";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import type {
	TrackerResolution,
	TrackerTransition,
} from "../tracker/schemas.ts";
import {
	buildTransitionBody,
	buildTransitionRequest,
	listTransitions,
	resolveStatusTarget,
	selectResolution,
	selectTransition,
	setIssueStatus,
	type TransitionExecutionResponse,
	type WorkflowClient,
} from "./transitions.ts";

const readyTransition: TrackerTransition = {
	id: "transition/1",
	to: { id: 7, key: "ready", display: "Ready" },
};
const fixedResolution: TrackerResolution = {
	id: 42,
	key: "fixed",
	name: "Fixed",
};

function workflowClient(
	execute: (...args: unknown[]) => Promise<unknown> = async () => [
		readyTransition,
	],
): { events: unknown[][]; client: WorkflowClient } {
	const events: unknown[][] = [];
	return {
		events,
		client: {
			getTransitions: async (...args: unknown[]) => {
				events.push(["transitions", ...args]);
				return [readyTransition];
			},
			getResolutions: async (...args: unknown[]) => {
				events.push(["resolutions", ...args]);
				return [fixedResolution];
			},
			executeTransition: async (...args: unknown[]) => {
				events.push(["execute", ...args]);
				return (await execute(...args)) as TransitionExecutionResponse;
			},
		},
	};
}

describe("workflow helpers", () => {
	test("normalizes aliases with one exact, non-recursive lookup", () => {
		expect(
			resolveStatusTarget(" review ", { review: "ready", ready: "closed" }),
		).toBe("ready");
		expect(resolveStatusTarget("Ready", { ready: "closed" })).toBe("Ready");
	});

	test("selects exact transition keys and builds encoded request bodies", () => {
		expect(selectTransition([readyTransition], "ready")).toEqual(
			readyTransition,
		);
		expect(buildTransitionBody("fixed")).toEqual({
			resolution: { key: "fixed" },
		});
		expect(buildTransitionBody()).toBeUndefined();
		expect(buildTransitionRequest(" BTB/1 ", "transition/1", "fixed")).toEqual({
			method: "POST",
			path: "/issues/BTB%2F1/transitions/transition%2F1/_execute",
			body: { resolution: { key: "fixed" } },
		});
	});

	test("reports no and ambiguous transition or resolution choices safely", () => {
		expect(() => selectTransition([readyTransition], "closed")).toThrow(
			new CliError(
				'No transition to status "closed". Available statuses: ready.',
				1,
				"INVALID_TRANSITION",
			),
		);
		const duplicate = { ...readyTransition, id: "transition/2" };
		expect(() =>
			selectTransition([readyTransition, duplicate], "ready"),
		).toThrow(/Available statuses: ready\./);
		expect(() => selectResolution([fixedResolution], "wontfix")).toThrow(
			/Available resolutions: fixed \(Fixed\)\./,
		);
	});

	test("lists with an injected client and does not require configuration", async () => {
		const { client, events } = workflowClient();
		await expect(listTransitions(" BTB-1 ", { client })).resolves.toEqual([
			readyTransition,
		]);
		expect(events.map(([name]) => name)).toEqual(["transitions"]);
		expect(events[0]?.[1]).toBe("BTB-1");
	});

	test("executes status in GET, optional GET, POST order with the exact body", async () => {
		const { client, events } = workflowClient();
		await expect(
			setIssueStatus("BTB-1", "review", {
				client,
				statusMap: { review: "ready" },
				resolution: "fixed",
				request: { timeoutMs: 25 },
			}),
		).resolves.toEqual([readyTransition]);
		expect(events.map(([name]) => name)).toEqual([
			"transitions",
			"resolutions",
			"execute",
		]);
		expect(events[2]).toEqual([
			"execute",
			"BTB-1",
			"transition/1",
			{ resolution: { key: "fixed" } },
			{ timeoutMs: 25 },
		]);
	});

	test("executes once without a resolution and normalizes malformed client data", async () => {
		const { client, events } = workflowClient(async () => undefined);
		await expect(
			setIssueStatus("BTB-1", "ready", { client }),
		).resolves.toBeUndefined();
		expect(events.map(([name]) => name)).toEqual(["transitions", "execute"]);

		const malformed = workflowClient(async () => "not-json");
		await expect(
			setIssueStatus("BTB-1", "ready", { client: malformed.client }),
		).rejects.toMatchObject({
			code: "INVALID_RESPONSE",
			status: 200,
		});
	});

	test("only treats an explicit required-resolution 422 specially", async () => {
		let resolutions = 0;
		const required = workflowClient(async () => {
			throw new TrackerApiError("validation", 422, '{"resolution":"required"}');
		});
		required.client.getResolutions = async () => {
			resolutions += 1;
			return [fixedResolution];
		};
		await expect(
			setIssueStatus("BTB-1", "ready", { client: required.client }),
		).rejects.toMatchObject({
			code: "INVALID_TRANSITION",
			message:
				"A resolution is required to complete this transition. Available resolutions: fixed (Fixed).",
		});
		expect(resolutions).toBe(1);

		const unrelated = workflowClient(async () => {
			throw new TrackerApiError("validation", 422, '{"error":"invalid value"}');
		});
		await expect(
			setIssueStatus("BTB-1", "ready", { client: unrelated.client }),
		).rejects.toMatchObject({
			status: 422,
		});
	});
});
