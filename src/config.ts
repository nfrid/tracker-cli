import { lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CliError } from "./errors.ts";

const DEFAULT_TRACKER_BASE_URL = "https://api.tracker.yandex.net/v2";
const PROJECT_CONFIG_NAME = ".tracker.json";

export type TrackerAuthType = "oauth" | "iam";
export type TrackerConfigSource =
	| "cli"
	| "environment"
	| "project"
	| "default"
	| "missing";
export type Environment = Record<string, string | undefined>;

export type TrackerConfig = {
	baseUrl: string;
	token: string;
	authType: TrackerAuthType;
	orgId?: string;
	cloudOrgId?: string;
	queue?: string;
	boardId?: number;
	statusMap?: Record<string, string>;
};

/** The non-secret project configuration accepted by .tracker.json. */
export type TrackerProjectConfig = {
	queue?: string;
	boardId?: number;
	statusMap?: Record<string, string>;
};

export type TrackerCliConfig = {
	queue?: string;
	boardId?: number | string;
	statusMap?: Record<string, string> | string;
};

export type TrackerConfigSources = {
	baseUrl: TrackerConfigSource;
	authType: TrackerConfigSource;
	token: TrackerConfigSource;
	orgId: TrackerConfigSource;
	cloudOrgId: TrackerConfigSource;
	queue: TrackerConfigSource;
	boardId: TrackerConfigSource;
	statusMap: TrackerConfigSource;
};

export type ResolvedTrackerConfig = {
	/** Token and organization IDs are included for programmatic use only. */
	config: Omit<TrackerConfig, "token"> & { token?: string };
	projectPath: string | null;
	sources: TrackerConfigSources;
};

export type ResolveTrackerConfigOptions = {
	cwd?: string;
	env?: Environment;
	cli?: TrackerCliConfig;
};

/** A safe, typed configuration failure. Its message never contains input data. */
export class TrackerConfigError extends CliError {
	readonly exposeMessage: boolean;

	constructor(
		message = "Tracker configuration is invalid",
		options: { exposeMessage?: boolean } = {},
	) {
		super(message, 1, "CONFIG_ERROR");
		this.name = "TrackerConfigError";
		this.exposeMessage = options.exposeMessage === true;
	}
}

/**
 * Resolve configuration without requiring credentials. This makes it possible
 * for `config show` to report missing credentials without exposing values.
 */
export function resolveTrackerConfig(
	options: ResolveTrackerConfigOptions = {},
): ResolvedTrackerConfig {
	const env = options.env ?? Bun.env;
	const project = readNearestProjectConfig(options.cwd ?? process.cwd());
	const cli = options.cli ?? {};

	const baseUrl = readEnvironmentString(env, "YANDEX_TRACKER_BASE_URL", {
		allowMissing: true,
	});
	const authType = readAuthType(env);
	const token = readEnvironmentString(env, "YANDEX_TRACKER_TOKEN", {
		allowMissing: true,
	});
	const orgId = readEnvironmentString(env, "YANDEX_TRACKER_ORG_ID", {
		allowMissing: true,
	});
	const cloudOrgId = readEnvironmentString(env, "YANDEX_TRACKER_CLOUD_ORG_ID", {
		allowMissing: true,
	});

	const queue = resolveOptionalString(
		cli,
		"queue",
		readEnvironmentString(env, "YANDEX_TRACKER_QUEUE", {
			allowMissing: true,
		}),
		project?.config.queue,
		"queue",
	);
	const boardId = resolveOptionalBoardId(
		cli,
		readEnvironmentValue(env, "YANDEX_TRACKER_BOARD_ID"),
		project?.config.boardId,
	);
	const statusMap = resolveStatusMap(
		cli,
		readEnvironmentValue(env, "YANDEX_TRACKER_STATUS_MAP"),
		project?.config.statusMap,
	);

	return {
		config: {
			baseUrl: baseUrl.value ?? DEFAULT_TRACKER_BASE_URL,
			token: token.value,
			authType: authType.value,
			orgId: orgId.value,
			cloudOrgId: cloudOrgId.value,
			queue: queue.value,
			boardId: boardId.value,
			statusMap: statusMap.value,
		},
		projectPath: project?.path ?? null,
		sources: {
			baseUrl: baseUrl.value === undefined ? "default" : baseUrl.source,
			authType: authType.source,
			token: token.source,
			orgId: orgId.source,
			cloudOrgId: cloudOrgId.source,
			queue: queue.source,
			boardId: boardId.source,
			statusMap: statusMap.source,
		},
	};
}

/** Resolve the legacy, authenticated API configuration. */
export function getTrackerConfig(env: Environment = Bun.env): TrackerConfig {
	return validateTrackerConfig(resolveTrackerConfig({ env }).config);
}

/** Validate the required secret and organization settings for API use. */
export function validateTrackerConfig(
	config: ResolvedTrackerConfig["config"],
): TrackerConfig {
	if (!config.token) {
		throw new TrackerConfigError(
			"YANDEX_TRACKER_TOKEN is required in the environment",
		);
	}

	if (!config.orgId && !config.cloudOrgId) {
		throw new TrackerConfigError(
			"YANDEX_TRACKER_ORG_ID or YANDEX_TRACKER_CLOUD_ORG_ID is required in the environment",
		);
	}

	return {
		...config,
		token: config.token,
		statusMap: config.statusMap ?? {},
	};
}

function readNearestProjectConfig(cwd: string): {
	path: string;
	config: TrackerProjectConfig;
} | null {
	let directory = resolve(cwd);

	while (true) {
		const candidate = join(directory, PROJECT_CONFIG_NAME);
		let exists = false;

		try {
			lstatSync(candidate);
			exists = true;
		} catch (error) {
			if (!isMissingPathError(error)) {
				throw projectReadError(candidate);
			}
		}

		if (exists) {
			return {
				path: candidate,
				config: parseProjectConfig(candidate),
			};
		}

		const parent = dirname(directory);
		if (parent === directory) return null;
		directory = parent;
	}
}

function parseProjectConfig(path: string): TrackerProjectConfig {
	let raw: string;

	try {
		raw = readFileSync(path, "utf8");
	} catch {
		throw projectReadError(path);
	}

	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw projectSchemaError(path);
	}

	if (!isPlainObject(value)) throw projectSchemaError(path);

	const allowed = new Set(["queue", "boardId", "statusMap"]);
	if (Object.keys(value).some((key) => !allowed.has(key))) {
		throw projectSchemaError(path);
	}

	let queue: string | undefined;
	if (Object.hasOwn(value, "queue")) {
		queue = parseNonEmptyString(value.queue);
		if (queue === undefined) throw projectSchemaError(path);
	}

	let boardId: number | undefined;
	if (Object.hasOwn(value, "boardId")) {
		boardId = parsePositiveBoardId(value.boardId);
		if (boardId === undefined) throw projectSchemaError(path);
	}

	let statusMap: Record<string, string> | undefined;
	if (Object.hasOwn(value, "statusMap")) {
		try {
			statusMap = parseStatusMap(value.statusMap);
		} catch {
			throw projectSchemaError(path);
		}
	}

	return { queue, boardId, statusMap };
}

function readEnvironmentValue(
	env: Environment,
	name: string,
): string | undefined {
	if (env[name] === undefined) return undefined;
	if (typeof env[name] !== "string") throw invalidEnvironment(name);
	return env[name];
}

function readEnvironmentString(
	env: Environment,
	name: string,
	options: { allowMissing: boolean },
): { value: string | undefined; source: TrackerConfigSource } {
	const raw = readEnvironmentValue(env, name);
	if (raw === undefined) {
		return {
			value: undefined,
			source: options.allowMissing ? "missing" : "default",
		};
	}

	const value = parseNonEmptyString(raw);
	if (value === undefined) throw invalidEnvironment(name);
	return { value, source: "environment" };
}

function readAuthType(env: Environment): {
	value: TrackerAuthType;
	source: TrackerConfigSource;
} {
	const raw = readEnvironmentValue(env, "YANDEX_TRACKER_TOKEN_TYPE");
	if (raw === undefined) return { value: "oauth", source: "default" };
	const value = raw.trim().toLowerCase();
	if (value !== "oauth" && value !== "iam") {
		throw invalidEnvironment("YANDEX_TRACKER_TOKEN_TYPE");
	}
	return { value, source: "environment" };
}

function resolveOptionalString(
	cli: TrackerCliConfig,
	key: "queue",
	environment: { value: string | undefined; source: TrackerConfigSource },
	project: string | undefined,
	name: string,
): { value: string | undefined; source: TrackerConfigSource } {
	if (cli[key] !== undefined) {
		const value = parseNonEmptyString(cli[key]);
		if (value === undefined) throw invalidCli(name);
		return { value, source: "cli" };
	}
	if (environment.value !== undefined) return environment;
	if (project !== undefined) return { value: project, source: "project" };
	return { value: undefined, source: "missing" };
}

function resolveOptionalBoardId(
	cli: TrackerCliConfig,
	environmentRaw: string | undefined,
	project: number | undefined,
): { value: number | undefined; source: TrackerConfigSource } {
	const environment =
		environmentRaw === undefined
			? undefined
			: parsePositiveBoardId(environmentRaw);
	if (environmentRaw !== undefined && environment === undefined) {
		throw invalidEnvironment("YANDEX_TRACKER_BOARD_ID");
	}
	if (cli.boardId !== undefined) {
		const value = parsePositiveBoardId(cli.boardId);
		if (value === undefined) throw invalidCli("boardId");
		return { value, source: "cli" };
	}
	if (environment !== undefined) {
		return { value: environment, source: "environment" };
	}
	if (project !== undefined) return { value: project, source: "project" };
	return { value: undefined, source: "missing" };
}

function resolveStatusMap(
	cli: TrackerCliConfig,
	environmentRaw: string | undefined,
	project: Record<string, string> | undefined,
): { value: Record<string, string>; source: TrackerConfigSource } {
	let environment: Record<string, string> | undefined;
	if (environmentRaw !== undefined) {
		try {
			environment = parseStatusMap(JSON.parse(environmentRaw));
		} catch {
			throw invalidEnvironment("YANDEX_TRACKER_STATUS_MAP");
		}
	}
	if (cli.statusMap !== undefined) {
		try {
			const value =
				typeof cli.statusMap === "string"
					? parseStatusMap(JSON.parse(cli.statusMap))
					: parseStatusMap(cli.statusMap);
			return { value, source: "cli" };
		} catch {
			throw invalidCli("statusMap");
		}
	}
	if (environment !== undefined) {
		return { value: environment, source: "environment" };
	}
	if (project !== undefined) return { value: project, source: "project" };
	return { value: {}, source: "default" };
}

/** Parse a CLI status-map value without reading environment or project files. */
export function parseStatusMapArgument(value: string): Record<string, string> {
	try {
		return parseStatusMap(JSON.parse(value));
	} catch {
		throw invalidCli("statusMap");
	}
}

function parseStatusMap(value: unknown): Record<string, string> {
	if (!isPlainObject(value)) throw new Error("invalid status map");
	const result: Record<string, string> = {};
	for (const [rawKey, rawValue] of Object.entries(value)) {
		const key = parseNonEmptyString(rawKey);
		const item = parseNonEmptyString(rawValue);
		if (key === undefined || item === undefined || Object.hasOwn(result, key)) {
			throw new Error("invalid status map");
		}
		Object.defineProperty(result, key, {
			configurable: true,
			enumerable: true,
			value: item,
			writable: true,
		});
	}
	return result;
}

function parseNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositiveBoardId(value: unknown): number | undefined {
	if (typeof value === "number") {
		return Number.isSafeInteger(value) && value > 0 ? value : undefined;
	}
	if (typeof value !== "string" || !/^\d+$/.test(value.trim()))
		return undefined;
	const parsed = Number(value.trim());
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isMissingPathError(error: unknown): boolean {
	return (
		error instanceof Error &&
		"code" in error &&
		(error as NodeJS.ErrnoException).code === "ENOENT"
	);
}

function projectReadError(path: string): TrackerConfigError {
	return new TrackerConfigError(
		`Unable to read project configuration at ${path}`,
		{
			exposeMessage: true,
		},
	);
}

function projectSchemaError(path: string): TrackerConfigError {
	return new TrackerConfigError(`Invalid project configuration at ${path}`, {
		exposeMessage: true,
	});
}

function invalidEnvironment(name: string): TrackerConfigError {
	return new TrackerConfigError(`Invalid ${name} configuration`);
}

function invalidCli(name: string): CliError {
	return new CliError(
		`Invalid CLI configuration value for ${name}`,
		1,
		"INVALID_ARGUMENT",
	);
}
