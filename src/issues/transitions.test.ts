import { afterEach, describe, expect, test } from "bun:test";
import type { TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerApiError } from "../tracker/client.ts";
import type {
	TrackerResolution,
	TrackerTransition,
} from "../tracker/schemas.ts";
import {
	buildTransitionBody,
	buildTransitionRequest,
	isResolutionRequiredResponse,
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
const workflowConfig: TrackerConfig = {
	authType: "oauth",
	baseUrl: "https://tracker.example/v2",
	orgId: "org",
	token: "token",
};
const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function workflowClient(
	execute: (...args: unknown[]) => Promise<unknown> = async () => [
		readyTransition,
	],
	transitions: TrackerTransition[] = [readyTransition],
	resolutions: TrackerResolution[] = [fixedResolution],
): { events: unknown[][]; client: WorkflowClient } {
	const events: unknown[][] = [];
	return {
		events,
		client: {
			getTransitions: async (...args: unknown[]) => {
				events.push(["transitions", ...args]);
				return transitions;
			},
			getResolutions: async (...args: unknown[]) => {
				events.push(["resolutions", ...args]);
				return resolutions;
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

	test("detects only nearby explicit resolution requirements", () => {
		for (const [body, expected] of [
			['{"message":"resolution is required"}', true],
			['{"message":"resolution is missing"}', true],
			['{"message":"resolution обязателен"}', true],
			['{"message":"resolution обязательна"}', true],
			['{"message":"resolution обязательно"}', true],
			['{"message":"resolution не указан"}', true],
			['{"field":"resolution","message":"is required"}', true],
			['{"path":"resolution","error":"missing"}', true],
			['[{"field":"resolution","reason":"обязательно"}]', true],
			['{"field":"resolution","message":"обязательна"}', true],
			['{"resolution":"required"}', true],
			["resolution not required", false],
			["resolution isn't required", false],
			["resolution is not missing", false],
			["resolution optional", false],
			["resolution not mandatory", false],
			["resolution не обязателен", false],
			["resolution не обязательна", false],
			["resolution не обязательно", false],
			["resolution не обязательны", false],
			["resolution не требуется", false],
			['{"resolution":"fixed","comment":"required"}', false],
			['{"field":"resolution","message":"not required"}', false],
			['{"field":"resolution","message":"optional"}', false],
			['{"field":"resolution","message":"isn\'t required"}', false],
			['{"field":"resolution","message":"не обязательна"}', false],
			['{"field":"summary","message":"is required"}', false],
			['{"field":"summary","message":"optional"}', false],
			['{"message":"resolution not required"}', false],
			['{"message":"resolution is not missing"}', false],
		] as const) {
			expect(isResolutionRequiredResponse(body)).toBe(expected);
		}
	});

	test("rejects custom-prototype transition bodies but accepts null-prototype bodies", () => {
		const inherited = Object.create({ key: "fixed" });
		expect(() => buildTransitionBody(inherited)).toThrow(CliError);
		class Resolution {
			key = "fixed";
		}
		expect(() => buildTransitionBody(new Resolution())).toThrow(CliError);
		const safe = Object.create(null) as { key: string };
		safe.key = "fixed";
		expect(buildTransitionBody(safe)).toEqual({
			resolution: { key: "fixed" },
		});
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

	test("rejects unsafe API transition and resolution values before POST", async () => {
		for (const transitions of [
			[{ ...readyTransition, id: "\u0000" }],
			[{ ...readyTransition, to: { ...readyTransition.to, key: "\ud800" } }],
		] as TrackerTransition[][]) {
			const { client, events } = workflowClient(
				async () => [readyTransition],
				transitions,
			);
			await expect(
				setIssueStatus("BTB-1", "ready", { client }),
			).rejects.toMatchObject({
				code: "INVALID_RESPONSE",
			});
			expect(events.map(([name]) => name)).toEqual(["transitions"]);
		}
		const unsafeResolution: TrackerResolution = {
			...fixedResolution,
			name: "\u0000",
		};
		const { client, events } = workflowClient(
			async () => [readyTransition],
			[readyTransition],
			[unsafeResolution],
		);
		await expect(
			setIssueStatus("BTB-1", "ready", { client, resolution: "fixed" }),
		).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
		expect(events.map(([name]) => name)).toEqual([
			"transitions",
			"resolutions",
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

	test("does not retry an execute POST and maps timeout and abort controls", async () => {
		let calls = 0;
		globalThis.fetch = (async (
			_input: string | URL | Request,
			_init?: RequestInit,
		) => {
			calls += 1;
			if (calls === 1) {
				return Response.json([
					{ id: "transition/1", to: { id: 7, key: "ready" } },
				]);
			}
			return new Response("retry", {
				status: 429,
				headers: { "Retry-After": "0" },
			});
		}) as unknown as typeof fetch;
		await expect(
			setIssueStatus("BTB-1", "ready", {
				config: workflowConfig,
				maxRetries: 5,
			}),
		).rejects.toMatchObject({ status: 429 });
		expect(calls).toBe(2);

		calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			if (calls === 1) {
				return Response.json([
					{ id: "transition/1", to: { id: 7, key: "ready" } },
				]);
			}
			return new Promise<Response>(() => {});
		}) as unknown as typeof fetch;
		await expect(
			setIssueStatus("BTB-1", "ready", {
				config: workflowConfig,
				timeoutMs: 5,
			}),
		).rejects.toMatchObject({ code: "TIMEOUT" });
		expect(calls).toBe(2);

		calls = 0;
		globalThis.fetch = (async () => {
			calls += 1;
			if (calls === 1) {
				return Response.json([
					{ id: "transition/1", to: { id: 7, key: "ready" } },
				]);
			}
			return new Promise<Response>(() => {});
		}) as unknown as typeof fetch;
		const controller = new AbortController();
		const pending = setIssueStatus("BTB-1", "ready", {
			config: workflowConfig,
			signal: controller.signal,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		controller.abort();
		await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
		expect(calls).toBe(2);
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
