import { describe, expect, test } from "bun:test";
import {
	assertIntegrationMutationAllowed,
	getIntegrationPolicy,
} from "./policy.ts";
import { runIntegrationProbe } from "./run.ts";

describe("integration policy", () => {
	test("is disabled and read-only by default", () => {
		const policy = getIntegrationPolicy({});
		expect(policy.enabled).toBe(false);
		expect(policy.readOnly).toBe(true);
		expect(policy.mutationsEnabled).toBe(false);
		expect(policy.reason).toContain("disabled");
	});

	test("accepts cloud-only credentials for a read-only opt-in", () => {
		const policy = getIntegrationPolicy({
			TRACKER_INTEGRATION: "1",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_CLOUD_ORG_ID: "cloud-org",
		});
		expect(policy.enabled).toBe(true);
		expect(policy.readOnly).toBe(true);
		expect(policy.mutationsEnabled).toBe(false);
	});

	test("credential-gated opt-in remains read-only without mutation controls", () => {
		const policy = getIntegrationPolicy({
			TRACKER_INTEGRATION: "1",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		});
		expect(policy.enabled).toBe(true);
		expect(policy.readOnly).toBe(true);
		expect(policy.mutationsEnabled).toBe(false);
		expect(() => assertIntegrationMutationAllowed(policy)).toThrow(/read-only/);
	});

	test("mutation opt-in still requires a designated queue", () => {
		const policy = getIntegrationPolicy({
			TRACKER_INTEGRATION: "1",
			TRACKER_INTEGRATION_MUTATIONS: "1",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		});
		expect(policy.mutationsEnabled).toBe(false);
		expect(() => assertIntegrationMutationAllowed(policy)).toThrow();
	});

	test("allows mutations only with both explicit controls", () => {
		const policy = getIntegrationPolicy({
			TRACKER_INTEGRATION: "1",
			TRACKER_INTEGRATION_MUTATIONS: "1",
			TRACKER_INTEGRATION_QUEUE: "SAFE",
			YANDEX_TRACKER_TOKEN: "token",
			YANDEX_TRACKER_ORG_ID: "org",
		});
		expect(policy.mutationsEnabled).toBe(true);
		expect(policy.queue).toBe("SAFE");
		expect(() => assertIntegrationMutationAllowed(policy)).not.toThrow();
	});

	test("skips an enabled probe without an explicit issue key", async () => {
		let reads = 0;
		let stdout = "";
		const code = await runIntegrationProbe({
			environment: {
				TRACKER_INTEGRATION: "1",
				YANDEX_TRACKER_TOKEN: "token",
				YANDEX_TRACKER_ORG_ID: "org",
			},
			stdout: { write: (value) => (stdout += value) },
			readIssue: async () => {
				reads += 1;
			},
		});
		expect(code).toBe(0);
		expect(reads).toBe(0);
		expect(stdout).toContain("TRACKER_INTEGRATION_ISSUE");
	});

	test("runs one injected read-only probe without exposing payload or secrets", async () => {
		let issue = "";
		let stdout = "";
		const code = await runIntegrationProbe({
			environment: {
				TRACKER_INTEGRATION: "1",
				TRACKER_INTEGRATION_ISSUE: "SAFE-1",
				YANDEX_TRACKER_TOKEN: "token-secret",
				YANDEX_TRACKER_CLOUD_ORG_ID: "cloud-secret",
			},
			stdout: { write: (value) => (stdout += value) },
			readIssue: async (value) => {
				issue = value;
				return { summary: "payload-secret" };
			},
		});
		expect(code).toBe(0);
		expect(issue).toBe("SAFE-1");
		expect(stdout).toContain("read-only issue probe passed");
		expect(stdout).not.toContain("payload-secret");
		expect(stdout).not.toContain("token-secret");
		expect(stdout).not.toContain("cloud-secret");
	});

	test("reports read-only probe failures without echoing error details", async () => {
		let stderr = "";
		const code = await runIntegrationProbe({
			environment: {
				TRACKER_INTEGRATION: "1",
				TRACKER_INTEGRATION_ISSUE: "SAFE-1",
				YANDEX_TRACKER_TOKEN: "token-secret",
				YANDEX_TRACKER_ORG_ID: "org-secret",
			},
			stderr: { write: (value) => (stderr += value) },
			readIssue: async () => {
				throw new Error("token-secret org-secret");
			},
		});
		expect(code).toBe(1);
		expect(stderr).toContain("read-only issue probe failed");
		expect(stderr).not.toContain("token-secret");
		expect(stderr).not.toContain("org-secret");
	});
});
