import { describe, expect, test } from "bun:test";
import {
	assertIntegrationMutationAllowed,
	getIntegrationPolicy,
} from "./policy.ts";

describe("integration policy", () => {
	test("is disabled and read-only by default", () => {
		const policy = getIntegrationPolicy({});
		expect(policy.enabled).toBe(false);
		expect(policy.readOnly).toBe(true);
		expect(policy.mutationsEnabled).toBe(false);
		expect(policy.reason).toContain("disabled");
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
});
