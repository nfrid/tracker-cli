import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import {
	TrackerApiError,
	TrackerClient,
	type TrackerRequestControls,
} from "../tracker/client.ts";
import { isValidTrackerHeaders } from "../tracker/request.ts";
import {
	executeTransitionResponseSchema,
	type JsonObject,
	resolutionsResponseSchema,
	type TrackerResolution,
	type TrackerTransition,
	transitionsResponseSchema,
} from "../tracker/schemas.ts";

export type WorkflowClient = Pick<
	TrackerClient,
	"getTransitions" | "getResolutions" | "executeTransition"
>;
export type TransitionClient = WorkflowClient;

export type WorkflowOptions = TrackerRequestControls & {
	config?: TrackerConfig;
	client?: WorkflowClient;
	statusMap?: Record<string, string>;
	/** Optional grouped request controls for callers that prefer this shape. */
	request?: TrackerRequestControls;
	controls?: TrackerRequestControls;
};
export type TransitionsOptions = WorkflowOptions;
export type StatusOptions = WorkflowOptions & {
	resolution?: string;
};

export type BuiltTransitionRequest = {
	method: "POST";
	path: `/issues/${string}/transitions/${string}/_execute`;
	body?: JsonObject;
};
export type TransitionBodyInput = string | Pick<TrackerResolution, "key">;

export type TransitionExecutionResponse =
	| TrackerTransition[]
	| JsonObject
	| undefined;

/** Normalize a workflow argument while rejecting unsafe URI values. */
export function normalizeWorkflowString(
	value: string,
	label = "Workflow value",
): string {
	if (typeof value !== "string") {
		throw invalidArgument(`${label} must be a string.`);
	}
	const normalized = value.trim();
	if (normalized.length === 0) {
		throw invalidArgument(`${label} must not be empty.`);
	}
	if (hasControlCharacter(normalized)) {
		throw invalidArgument(`${label} must not contain control characters.`);
	}
	if (hasUnpairedSurrogate(normalized)) {
		throw invalidArgument(`${label} must contain valid Unicode characters.`);
	}
	return normalized;
}

export function normalizeWorkflowIssueKey(issueKey: string): string {
	return normalizeWorkflowString(issueKey, "Issue key");
}

/** Compatibility alias for callers that use the generic issue-key name. */
export const normalizeIssueKey = normalizeWorkflowIssueKey;

export function normalizeWorkflowKey(key: string): string {
	return normalizeWorkflowString(key, "Workflow key");
}

/** Resolve exactly one status-map alias. Mapped values are never looked up again. */
export function resolveStatusTarget(
	target: string,
	statusMap: Record<string, string> = {},
): string {
	const normalizedTarget = normalizeWorkflowString(target, "Status target");
	const normalizedMap = normalizeStatusMap(statusMap);
	return Object.hasOwn(normalizedMap, normalizedTarget)
		? (normalizedMap[normalizedTarget] as string)
		: normalizedTarget;
}

/** Select a unique transition by exact, case-sensitive `to.key` matching. */
export function selectTransition(
	transitions: TrackerTransition[],
	target: string,
): TrackerTransition {
	const items = parseTransitions(transitions, false);
	const canonicalTarget = normalizeWorkflowString(target, "Status target");
	const matches = items.filter(
		(transition) => transition.to.key === canonicalTarget,
	);
	if (matches.length !== 1) {
		throw invalidTransition(
			matches.length === 0
				? `No transition to status "${canonicalTarget}".`
				: `Status "${canonicalTarget}" has multiple transitions.`,
			availableStatusChoices(items),
			"statuses",
		);
	}
	return matches[0] as TrackerTransition;
}

/** Select a unique resolution by exact, case-sensitive key matching. */
export function selectResolution(
	resolutions: TrackerResolution[],
	key: string,
): TrackerResolution {
	const items = parseResolutions(resolutions, false);
	const canonicalKey = normalizeWorkflowString(key, "Resolution key");
	const matches = items.filter((resolution) => resolution.key === canonicalKey);
	if (matches.length !== 1) {
		throw invalidTransition(
			matches.length === 0
				? `No resolution with key "${canonicalKey}".`
				: `Resolution "${canonicalKey}" is ambiguous.`,
			availableResolutionChoices(items),
			"resolutions",
		);
	}
	return matches[0] as TrackerResolution;
}

/** Build the exact optional execute body. */
export function buildTransitionBody(
	resolution?: TransitionBodyInput,
): JsonObject | undefined {
	if (resolution === undefined) return undefined;
	try {
		if (typeof resolution !== "string") {
			if (
				!isPlainRecord(resolution) ||
				!Object.hasOwn(resolution, "key") ||
				typeof resolution.key !== "string"
			) {
				throw invalidArgument("Resolution must include a string key.");
			}
			resolution = resolution.key;
		}
		return {
			resolution: {
				key: normalizeWorkflowString(resolution, "Resolution key"),
			},
		};
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidArgument("Resolution must include a string key.");
	}
}

/** Build the exact Tracker execute request without performing I/O. */
export function buildTransitionRequest(
	issueKey: string,
	transitionId: string,
	resolution?: TransitionBodyInput,
): BuiltTransitionRequest {
	const key = normalizeWorkflowIssueKey(issueKey);
	const id = normalizeWorkflowString(transitionId, "Transition ID");
	const body = buildTransitionBody(resolution);
	return {
		method: "POST",
		path: `/issues/${encodeURIComponent(key)}/transitions/${encodeURIComponent(id)}/_execute`,
		...(body === undefined ? {} : { body }),
	};
}

/** List available transitions with one typed GET request. */
export async function listTransitions(
	issueKey: string,
	options: WorkflowOptions = {},
): Promise<TrackerTransition[]> {
	try {
		const normalizedKey = normalizeWorkflowIssueKey(issueKey);
		const validated = prepareWorkflow(options);
		const transitions = await validated.client.getTransitions(
			normalizedKey,
			validated.controls,
		);
		return parseTransitions(transitions, true);
	} catch (error) {
		throw normalizeWorkflowError(error);
	}
}

/**
 * Resolve a status, optionally resolve its required resolution, and execute it.
 * Reads are delegated to TrackerClient (and may use its safe retries); the
 * execute call is made exactly once by this function.
 */
export async function setIssueStatus(
	issueKey: string,
	target: string,
	options: StatusOptions = {},
): Promise<TransitionExecutionResponse> {
	try {
		const normalizedKey = normalizeWorkflowIssueKey(issueKey);
		const validated = prepareWorkflow(options);
		const canonicalTarget = resolveStatusTarget(target, validated.statusMap);
		const transitions = parseTransitions(
			await validated.client.getTransitions(normalizedKey, validated.controls),
			true,
		);
		const transition = selectTransition(transitions, canonicalTarget);
		const transitionId = normalizeWorkflowString(
			transition.id,
			"Transition ID",
		);

		let resolutions: TrackerResolution[] | undefined;
		let selectedResolution: TrackerResolution | undefined;
		if (hasDefinedOwnProperty(options, "resolution")) {
			if (options.resolution === undefined) {
				throw invalidArgument("Resolution must be a string when supplied.");
			}
			const requestedResolution = normalizeWorkflowString(
				options.resolution,
				"Resolution key",
			);
			resolutions = parseResolutions(
				await validated.client.getResolutions(validated.controls),
				true,
			);
			selectedResolution = selectResolution(resolutions, requestedResolution);
		}

		const body = buildTransitionBody(selectedResolution?.key);
		try {
			const result = await validated.client.executeTransition(
				normalizedKey,
				transitionId,
				body,
				validated.controls,
			);
			return parseExecutionResponse(result);
		} catch (error) {
			if (
				error instanceof TrackerApiError &&
				error.status === 422 &&
				isResolutionRequiredResponse(error.responseBody)
			) {
				// Reuse the already-read list when a caller supplied a resolution;
				// otherwise this is the one resolution lookup requested by the API.
				resolutions ??= parseResolutions(
					await validated.client.getResolutions(validated.controls),
					true,
				);
				throw resolutionRequiredError(resolutions);
			}
			throw error;
		}
	} catch (error) {
		throw normalizeWorkflowError(error);
	}
}

export function isResolutionRequiredResponse(responseBody: string): boolean {
	if (typeof responseBody !== "string") return false;
	const text = responseBody.trim();
	if (text.length === 0) return false;

	if (text.startsWith("{") || text.startsWith("[")) {
		try {
			return hasResolutionRequiredContext(JSON.parse(text));
		} catch {
			return false;
		}
	}
	return hasResolutionRequiredPhrase(text);
}

function hasResolutionRequiredContext(value: unknown, field?: string): boolean {
	if (typeof value === "string") {
		return hasResolutionRequiredPhrase(field ? `${field}: ${value}` : value);
	}
	if (Array.isArray(value)) {
		return value.some((item) => hasResolutionRequiredContext(item));
	}
	if (!isPlainRecord(value)) return false;

	const entries = Object.entries(value);
	if (hasResolutionRequiredSiblings(entries)) return true;
	return entries.some(([key, item]) => hasResolutionRequiredContext(item, key));
}

function hasResolutionRequiredSiblings(
	entries: Array<[string, unknown]>,
): boolean {
	const identity = entries.some(
		([key, value]) =>
			isResolutionIdentityField(key) &&
			typeof value === "string" &&
			isResolutionIdentity(value),
	);
	if (!identity) return false;
	return entries.some(
		([key, value]) =>
			isResolutionRequirementField(key) &&
			typeof value === "string" &&
			hasRequirementMarker(value),
	);
}

function isResolutionIdentityField(key: string): boolean {
	return ["field", "path", "property", "name"].includes(key.toLowerCase());
}

function isResolutionRequirementField(key: string): boolean {
	return ["message", "error", "reason"].includes(key.toLowerCase());
}

function isResolutionIdentity(value: string): boolean {
	return /(?:^|[^a-z0-9])resolution(?:$|[^a-z0-9])/i.test(value.trim());
}

function hasRequirementMarker(value: string): boolean {
	const text = value.replaceAll(/\s+/g, " ").trim();
	if (hasNegativeRequirementWording(text)) return false;
	return hasPositiveRequirementMarker(text);
}

function hasResolutionRequiredPhrase(value: string): boolean {
	const text = value.replaceAll(/\s+/g, " ").trim();
	if (!/resolution/i.test(text)) return false;
	if (hasNegativeRequirementWording(text)) return false;
	return hasPositiveRequirementMarker(text);
}

function hasNegativeRequirementWording(value: string): boolean {
	return /(?:\b(?:not\s+(?:required|missing|mandatory)|is\s+not\s+(?:required|missing|mandatory)|isn[’']t\s+(?:required|missing|mandatory)|optional)\b|не\s+обязател|не\s+требуется)/i.test(
		value,
	);
}

function hasPositiveRequirementMarker(value: string): boolean {
	return /(?:required|missing|обязател|не\s+указан(?:а)?)/i.test(value);
}

type PreparedWorkflow = {
	client: WorkflowClient;
	controls: TrackerRequestControls;
	statusMap: Record<string, string>;
};

function prepareWorkflow(options: WorkflowOptions): PreparedWorkflow {
	if (!isPlainRecord(options)) {
		throw invalidArgument("Workflow options must be an object.");
	}
	validateWorkflowOptions(options);

	const hasClient = hasDefinedOwnProperty(options, "client");
	const client = hasClient ? options.client : undefined;
	let resolvedConfig: TrackerConfig | undefined;
	if (client === undefined) {
		resolvedConfig = hasDefinedOwnProperty(options, "config")
			? options.config
			: getTrackerConfig();
		validateRuntimeTrackerConfig(resolvedConfig);
	}
	const workflowClient =
		client ?? new TrackerClient(resolvedConfig as TrackerConfig);
	const statusMap = hasDefinedOwnProperty(options, "statusMap")
		? options.statusMap
		: resolvedConfig?.statusMap;
	return {
		client: workflowClient,
		controls: mergeRequestControls(options),
		statusMap: normalizeStatusMap(statusMap ?? {}),
	};
}

function validateWorkflowOptions(options: Record<string, unknown>): void {
	for (const name of ["request", "controls"] as const) {
		if (!hasDefinedOwnProperty(options, name)) continue;
		if (!isPlainRecord(options[name])) {
			throw invalidArgument(`Workflow ${name} must be an object.`);
		}
		validateControls(options[name] as Record<string, unknown>);
	}
	validateControls(options);

	if (hasDefinedOwnProperty(options, "client")) {
		const client = options.client;
		if (
			!isObjectLike(client) ||
			typeof client.getTransitions !== "function" ||
			typeof client.getResolutions !== "function" ||
			typeof client.executeTransition !== "function"
		) {
			throw invalidArgument("Workflow client is invalid.");
		}
	}
	if (hasDefinedOwnProperty(options, "config")) {
		validateRuntimeTrackerConfig(options.config);
	}
	if (hasDefinedOwnProperty(options, "statusMap")) {
		normalizeStatusMap(options.statusMap);
	}
	if (
		hasDefinedOwnProperty(options, "resolution") &&
		options.resolution !== undefined &&
		typeof options.resolution !== "string"
	) {
		throw invalidArgument("Resolution must be a string when supplied.");
	}
}

function validateControls(value: Record<string, unknown>): void {
	if (
		hasDefinedOwnProperty(value, "headers") &&
		!isValidTrackerHeaders(value.headers)
	) {
		throw invalidArgument("Workflow request headers are invalid.");
	}
	if (
		hasDefinedOwnProperty(value, "timeoutMs") &&
		!isFiniteNonNegative(value.timeoutMs)
	) {
		throw invalidArgument("Workflow timeoutMs is invalid.");
	}
	for (const name of ["maxRetries", "maxRetryDelayMs"] as const) {
		if (
			hasDefinedOwnProperty(value, name) &&
			(!Number.isInteger(value[name]) || (value[name] as number) < 0)
		) {
			throw invalidArgument(`Workflow ${name} is invalid.`);
		}
	}
	if (hasDefinedOwnProperty(value, "signal")) {
		const signal = value.signal;
		if (
			!isObjectLike(signal) ||
			typeof signal.addEventListener !== "function" ||
			typeof signal.removeEventListener !== "function" ||
			typeof signal.aborted !== "boolean"
		) {
			throw invalidArgument("Workflow signal is invalid.");
		}
	}
}

function validateRuntimeTrackerConfig(
	value: unknown,
): asserts value is TrackerConfig {
	if (
		!isPlainRecord(value) ||
		typeof value.baseUrl !== "string" ||
		!isHttpUrl(value.baseUrl) ||
		typeof value.token !== "string" ||
		value.token.trim().length === 0 ||
		(value.authType !== "oauth" && value.authType !== "iam")
	) {
		throw invalidArgument("Tracker config is invalid.");
	}
	const orgId = value.orgId;
	const cloudOrgId = value.cloudOrgId;
	if (
		(orgId !== undefined && typeof orgId !== "string") ||
		(cloudOrgId !== undefined && typeof cloudOrgId !== "string") ||
		(typeof orgId !== "string" && typeof cloudOrgId !== "string") ||
		(typeof orgId === "string" && orgId.trim().length === 0) ||
		(typeof cloudOrgId === "string" && cloudOrgId.trim().length === 0)
	) {
		throw invalidArgument("Tracker config is invalid.");
	}
	if (value.statusMap !== undefined) normalizeStatusMap(value.statusMap);
}

function normalizeStatusMap(value: unknown): Record<string, string> {
	if (!isPlainRecord(value)) {
		throw invalidArgument("Status map is invalid.");
	}
	const result: Record<string, string> = {};
	for (const [key, item] of Object.entries(value)) {
		if (typeof item !== "string") {
			throw invalidArgument("Status map is invalid.");
		}
		const normalizedKey = normalizeWorkflowString(key, "Status alias");
		const normalizedValue = normalizeWorkflowString(item, "Status target");
		if (Object.hasOwn(result, normalizedKey)) {
			throw invalidArgument("Status map is invalid.");
		}
		Object.defineProperty(result, normalizedKey, {
			configurable: true,
			enumerable: true,
			value: normalizedValue,
			writable: true,
		});
	}
	return result;
}

function parseTransitions(
	value: unknown,
	fromClient: boolean,
): TrackerTransition[] {
	const parsed = transitionsResponseSchema.safeParse(value);
	if (!parsed.success) {
		if (fromClient) throw invalidTrackerResponse();
		throw invalidArgument("Transitions must be an array of valid transitions.");
	}
	return sanitizeTransitions(parsed.data, fromClient);
}

function parseResolutions(
	value: unknown,
	fromClient: boolean,
): TrackerResolution[] {
	const parsed = resolutionsResponseSchema.safeParse(value);
	if (!parsed.success) {
		if (fromClient) throw invalidTrackerResponse();
		throw invalidArgument("Resolutions must be an array of valid resolutions.");
	}
	return sanitizeResolutions(parsed.data, fromClient);
}

function parseExecutionResponse(value: unknown): TransitionExecutionResponse {
	const parsed = executeTransitionResponseSchema.safeParse(value);
	if (!parsed.success) {
		if (value === undefined) return undefined;
		throw invalidTrackerResponse();
	}
	if (Array.isArray(parsed.data)) return sanitizeTransitions(parsed.data, true);
	return parsed.data;
}

function sanitizeTransitions(
	transitions: TrackerTransition[],
	fromClient: boolean,
): TrackerTransition[] {
	try {
		return transitions.map((transition) => ({
			...transition,
			id: normalizeWorkflowString(transition.id, "Transition ID"),
			to: {
				...transition.to,
				key: normalizeWorkflowString(transition.to.key, "Transition status"),
			},
		}));
	} catch (error) {
		if (fromClient) throw invalidTrackerResponse();
		if (error instanceof CliError) throw error;
		throw invalidArgument("Transitions contain invalid values.");
	}
}

function sanitizeResolutions(
	resolutions: TrackerResolution[],
	fromClient: boolean,
): TrackerResolution[] {
	try {
		return resolutions.map((resolution) => ({
			...resolution,
			key: normalizeWorkflowString(resolution.key, "Resolution key"),
			name: normalizeWorkflowString(resolution.name, "Resolution name"),
		}));
	} catch (error) {
		if (fromClient) throw invalidTrackerResponse();
		if (error instanceof CliError) throw error;
		throw invalidArgument("Resolutions contain invalid values.");
	}
}

function invalidTrackerResponse(): TrackerApiError {
	return new TrackerApiError(
		"Yandex Tracker API returned an invalid response",
		200,
		"",
		{ code: "INVALID_RESPONSE" },
	);
}

function resolutionRequiredError(resolutions: TrackerResolution[]): CliError {
	return invalidTransition(
		"A resolution is required to complete this transition.",
		availableResolutionChoices(resolutions),
		"resolutions",
	);
}

function invalidTransition(
	message: string,
	choices: string[],
	noun: "statuses" | "resolutions",
): CliError {
	return new CliError(
		`${message} Available ${noun}: ${choices.length > 0 ? choices.join(", ") : "(none)"}.`,
		1,
		"INVALID_TRANSITION",
	);
}

function availableStatusChoices(transitions: TrackerTransition[]): string[] {
	return [
		...new Set(transitions.map((transition) => transition.to.key)),
	].sort();
}

function availableResolutionChoices(
	resolutions: TrackerResolution[],
): string[] {
	return [
		...new Set(
			resolutions.map((resolution) => `${resolution.key} (${resolution.name})`),
		),
	].sort();
}

function mergeRequestControls(
	options: WorkflowOptions,
): TrackerRequestControls {
	const result: TrackerRequestControls = {};
	copyControls(
		result,
		hasDefinedOwnProperty(options, "controls") ? options.controls : undefined,
	);
	copyControls(
		result,
		hasDefinedOwnProperty(options, "request") ? options.request : undefined,
	);
	copyControls(result, options);
	return result;
}

function copyControls(result: TrackerRequestControls, controls: unknown): void {
	if (!isPlainRecord(controls)) return;
	for (const name of [
		"headers",
		"timeoutMs",
		"signal",
		"maxRetries",
		"maxRetryDelayMs",
	] as const) {
		if (hasDefinedOwnProperty(controls, name))
			result[name] = controls[name] as never;
	}
}

function normalizeWorkflowError(error: unknown): unknown {
	if (error instanceof CliError || error instanceof TrackerApiError)
		return error;
	return invalidArgument("Workflow operation failed.");
}

function hasDefinedOwnProperty(
	input: Record<string, unknown>,
	field: string,
): boolean {
	return Object.hasOwn(input, field) && input[field] !== undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	try {
		if (typeof value !== "object" || value === null || Array.isArray(value))
			return false;
		const prototype = Object.getPrototypeOf(value);
		return prototype === Object.prototype || prototype === null;
	} catch {
		return false;
	}
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isFiniteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const codePoint = character.codePointAt(0) ?? 0;
		if (
			(codePoint >= 0 && codePoint <= 0x1f) ||
			(codePoint >= 0x7f && codePoint <= 0x9f)
		)
			return true;
	}
	return false;
}

function hasUnpairedSurrogate(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const codeUnit = value.charCodeAt(index);
		if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				index += 1;
				continue;
			}
			return true;
		}
		if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) return true;
	}
	return false;
}

function invalidArgument(message: string): CliError {
	return new CliError(message, 1, "INVALID_ARGUMENT");
}
