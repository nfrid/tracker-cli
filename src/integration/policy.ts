export type IntegrationEnvironment = Record<string, string | undefined>;

export type IntegrationPolicy = {
	enabled: boolean;
	readOnly: boolean;
	mutationsEnabled: boolean;
	queue?: string;
	reason: string;
};

/**
 * Integration tests are opt-in and never mutate Tracker by default. A live
 * mutation run needs a separate opt-in and an explicitly designated queue.
 */
export function getIntegrationPolicy(
	environment: IntegrationEnvironment = Bun.env,
): IntegrationPolicy {
	const requested = environment.TRACKER_INTEGRATION === "1";
	const hasCredentials = Boolean(
		environment.YANDEX_TRACKER_TOKEN?.trim() &&
			(environment.YANDEX_TRACKER_ORG_ID?.trim() ||
				environment.YANDEX_TRACKER_CLOUD_ORG_ID?.trim()),
	);
	const queue = environment.TRACKER_INTEGRATION_QUEUE?.trim() || undefined;
	if (!requested) {
		return {
			enabled: false,
			readOnly: true,
			mutationsEnabled: false,
			...(queue === undefined ? {} : { queue }),
			reason: "disabled (set TRACKER_INTEGRATION=1 to opt in)",
		};
	}
	if (!hasCredentials) {
		return {
			enabled: false,
			readOnly: true,
			mutationsEnabled: false,
			...(queue === undefined ? {} : { queue }),
			reason: "skipped (Tracker credentials are not configured)",
		};
	}
	const mutationOptIn = environment.TRACKER_INTEGRATION_MUTATIONS === "1";
	if (!mutationOptIn || queue === undefined) {
		return {
			enabled: true,
			readOnly: true,
			mutationsEnabled: false,
			...(queue === undefined ? {} : { queue }),
			reason:
				"read-only (mutations require TRACKER_INTEGRATION_MUTATIONS=1 and TRACKER_INTEGRATION_QUEUE)",
		};
	}
	return {
		enabled: true,
		readOnly: false,
		mutationsEnabled: true,
		queue,
		reason: `mutation opt-in enabled for designated queue ${queue}`,
	};
}

export function assertIntegrationMutationAllowed(
	policy: IntegrationPolicy,
): void {
	if (!policy.mutationsEnabled || policy.queue === undefined) {
		throw new Error(`Integration mutations are not allowed: ${policy.reason}`);
	}
}
