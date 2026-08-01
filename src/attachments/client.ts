import { getTrackerConfig, type TrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { normalizeOpaqueIdentifier } from "../tracker/identifiers.ts";
import {
	isValidTrackerHeaders,
	type TrackerRequestOptions,
	request as trackerRequest,
} from "../tracker/request.ts";
import { normalizeAttachmentFilename, sanitizeFilename } from "./filenames.ts";
import { makeAttachmentDirectory, writeAttachmentResponse } from "./files.ts";
import {
	assertPlainDataRecord,
	buildDeleteAttachmentRequest,
	buildDownloadAttachmentRequest,
	buildListAttachmentsRequest,
	buildUploadAttachmentRequest,
	buildUploadTemporaryAttachmentRequest,
	readDataProperty,
	rejectUnknownKeys,
} from "./requests.ts";
import {
	type Attachment,
	type AttachmentUploadResponse,
	attachmentSchema,
	attachmentsResponseSchema,
	attachmentUploadResponseSchema,
} from "./schemas.ts";
import type {
	AttachmentDownloadMetadata,
	AttachmentFile,
	AttachmentRequestControls,
	AttachmentsRequestClient,
	AttachmentsServiceOptions,
	BuiltAttachmentRequest,
	DeleteAttachmentOptions,
	DownloadAttachmentOptions,
	ListAttachmentsOptions,
	UploadAttachmentOptions,
	UploadTemporaryAttachmentOptions,
} from "./types.ts";

const DEFAULT_ATTACHMENT_LIMIT = 1_000;
const DEFAULT_MAX_READ_RETRIES = 2;
const SHARED_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
	"config",
	"client",
	"request",
	"controls",
	"baseUrl",
] as const;
const REQUEST_KEYS = [
	"headers",
	"timeoutMs",
	"signal",
	"maxRetries",
	"maxRetryDelayMs",
] as const;
const TRUSTED_BLOB_TYPE_GETTER = Object.getOwnPropertyDescriptor(
	Blob.prototype,
	"type",
)?.get;
const TRUSTED_BLOB_NAME_GETTER = Object.getOwnPropertyDescriptor(
	Blob.prototype,
	"name",
)?.get;
const TRUSTED_FILE_NAME_GETTER =
	typeof File === "undefined"
		? undefined
		: Object.getOwnPropertyDescriptor(File.prototype, "name")?.get;

/** Adapter that keeps official attachment operations out of TrackerClient. */
export class TrackerAttachmentsClient implements AttachmentsRequestClient {
	readonly baseUrl: string;

	constructor(private readonly config: TrackerConfig) {
		this.baseUrl = config.baseUrl;
	}

	request<T>(
		path: string,
		options: TrackerRequestOptions<T>,
	): Promise<T | undefined | Response> {
		return trackerRequest(this.config, path, options) as Promise<
			T | undefined | Response
		>;
	}
}

export function createAttachmentsClient(
	config: TrackerConfig,
): TrackerAttachmentsClient {
	return new TrackerAttachmentsClient(config);
}

export async function listAttachments(
	issue: string,
	options: ListAttachmentsOptions = {},
): Promise<Attachment[]> {
	assertServiceOptions(options, "List attachments options", [
		...SHARED_KEYS,
		"limit",
	]);
	const limit = normalizeLimit(readDataProperty(options, "limit").value);
	const built = buildListAttachmentsRequest(issue);
	const client = resolveClient(options);
	const result = await client.request<Attachment[]>(built.path, {
		...requestControls(options),
		method: "GET",
		version: "v3",
		maxRetries: readRetryCount(options),
		schema: attachmentsResponseSchema,
	});
	if (!Array.isArray(result)) throw invalidResponse();
	return result.slice(0, limit);
}

export async function uploadAttachment(
	issue: string,
	file: AttachmentFile,
	options: UploadAttachmentOptions = {},
): Promise<Attachment> {
	const result = await upload(issue, file, options, false);
	if (typeof result !== "object" || result === null || !("name" in result)) {
		throw invalidResponse();
	}
	return result as Attachment;
}

export async function uploadTemporaryAttachment(
	file: AttachmentFile,
	options: UploadTemporaryAttachmentOptions = {},
): Promise<AttachmentUploadResponse> {
	return upload(undefined, file, options, true);
}

export async function deleteAttachment(
	issue: string,
	fileId: string,
	options: DeleteAttachmentOptions = {},
): Promise<null> {
	assertServiceOptions(options, "Delete attachment options", SHARED_KEYS);
	const built = buildDeleteAttachmentRequest(issue, fileId);
	const client = resolveClient(options);
	await client.request(built.path, {
		...requestControls(options),
		method: "DELETE",
		version: "v3",
		maxRetries: 0,
	});
	return null;
}

export async function downloadAttachment(
	issue: string,
	fileId: string,
	options: DownloadAttachmentOptions = {},
): Promise<AttachmentDownloadMetadata> {
	const normalizedIssue = normalizeOpaqueIdentifier(issue);
	const normalizedFileId = normalizeOpaqueIdentifier(fileId);
	assertServiceOptions(options, "Download attachment options", [
		...SHARED_KEYS,
		"filename",
		"dir",
	]);
	const filenameValue = readDataProperty(options, "filename");
	let metadata: Attachment | undefined;
	let filename: string;
	if (filenameValue.present && filenameValue.value !== undefined) {
		filename = normalizeAttachmentFilename(filenameValue.value);
	} else {
		const items = await listAttachments(issue, {
			...copySharedOptions(options),
			limit: DEFAULT_ATTACHMENT_LIMIT,
		});
		const matches = items.filter(
			(item) => String(item.id) === normalizedFileId,
		);
		if (matches.length !== 1) {
			throw new CliError(
				matches.length === 0
					? "Attachment ID was not found in issue metadata."
					: "Attachment ID was not unique in issue metadata.",
				1,
				matches.length === 0 ? "NOT_FOUND" : "API_ERROR",
			);
		}
		const match = matches[0];
		if (!match) throw invalidResponse();
		metadata = match;
		filename = match.name;
	}

	const client = resolveClient(options);
	let built: BuiltAttachmentRequest;
	try {
		built = buildDownloadAttachmentRequest(
			normalizedIssue,
			normalizedFileId,
			filename,
		);
	} catch (error) {
		if (metadata === undefined) throw error;
		built = buildDownloadAttachmentRequest(
			normalizedIssue,
			normalizedFileId,
			sanitizeFilename(filename),
		);
	}
	const controls = requestControls(options);
	const headers = new Headers(controls.headers);
	headers.set("Accept", "*/*");
	const response = await client.request(built.path, {
		...controls,
		method: "GET",
		version: "v3",
		headers,
		maxRetries: readRetryCount(options),
	});
	if (!(response instanceof Response)) throw invalidResponse();
	const directory = await makeAttachmentDirectory(options.dir);
	const written = await writeAttachmentResponse(response, directory, filename);
	return {
		...(metadata ?? {}),
		id: String(metadata?.id ?? fileId),
		name: written.filename,
		path: written.path,
	};
}

async function upload(
	issue: string | undefined,
	file: AttachmentFile,
	options: UploadAttachmentOptions,
	temporary: boolean,
): Promise<Attachment | AttachmentUploadResponse> {
	assertServiceOptions(options, "Upload attachment options", [
		...SHARED_KEYS,
		"filename",
		"multipartName",
	]);
	if (!(file instanceof Blob)) {
		throw new CliError(
			"Attachment file must be a Blob.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	const filenameValue = readDataProperty(options, "filename");
	const multipartNameValue = readDataProperty(options, "multipartName");
	const hasFilename =
		filenameValue.present && filenameValue.value !== undefined;
	const filename = hasFilename
		? normalizeAttachmentFilename(filenameValue.value)
		: multipartNameValue.present && multipartNameValue.value !== undefined
			? normalizeAttachmentFilename(multipartNameValue.value)
			: inferBlobFilename(file);
	const built = temporary
		? buildUploadTemporaryAttachmentRequest(hasFilename ? { filename } : {})
		: buildUploadAttachmentRequest(issue as string, {
				...(hasFilename ? { filename } : {}),
			});
	const form = new FormData();
	// Wrapping BunFile keeps Bun from replacing the requested multipart name
	// with its absolute source path; the Blob remains lazy until fetch reads it.
	let fileType: string;
	try {
		if (!TRUSTED_BLOB_TYPE_GETTER) throw new Error();
		fileType = Reflect.apply(TRUSTED_BLOB_TYPE_GETTER, file, []);
	} catch {
		throw new CliError(
			"Attachment file metadata is invalid.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	let namedFile: File;
	try {
		namedFile = new File([file], filename, { type: fileType });
	} catch {
		throw new CliError(
			"Attachment file metadata is invalid.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	form.append("file", namedFile, filename);
	const client = resolveClient(options);
	const result = await client.request<Attachment | AttachmentUploadResponse>(
		built.path,
		{
			...requestControls(options),
			method: "POST",
			version: "v3",
			query: built.query,
			body: form,
			maxRetries: 0,
			schema: temporary ? attachmentUploadResponseSchema : attachmentSchema,
		},
	);
	if (!result || result instanceof Response) throw invalidResponse();
	return result;
}

function inferBlobFilename(file: Blob): string {
	let name: unknown;
	let ownName: PropertyDescriptor | undefined;
	try {
		ownName = Object.getOwnPropertyDescriptor(file, "name");
	} catch {
		throw new CliError(
			"Attachment file metadata is invalid.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	if (ownName && Object.hasOwn(ownName, "value")) {
		name = ownName.value;
	} else {
		try {
			if (TRUSTED_FILE_NAME_GETTER && file instanceof File) {
				name = Reflect.apply(TRUSTED_FILE_NAME_GETTER, file, []);
			} else if (TRUSTED_BLOB_NAME_GETTER) {
				name = Reflect.apply(TRUSTED_BLOB_NAME_GETTER, file, []);
			}
		} catch {
			throw new CliError(
				"Attachment file metadata is invalid.",
				1,
				"INVALID_ARGUMENT",
			);
		}
	}
	if (typeof name !== "string" || name.length === 0) return "attachment";
	const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
	const candidate = slash >= 0 ? name.slice(slash + 1) : name;
	try {
		return normalizeAttachmentFilename(candidate);
	} catch {
		return "attachment";
	}
}

function resolveClient(
	options: AttachmentsServiceOptions,
): AttachmentsRequestClient {
	const injected = readDataProperty(options, "client");
	if (injected.present && injected.value !== undefined) {
		return normalizeInjectedClient(injected.value);
	}
	const config = options.config ?? getTrackerConfig();
	return createAttachmentsClient(config);
}

function normalizeInjectedClient(value: unknown): AttachmentsRequestClient {
	try {
		if (
			value === null ||
			(typeof value !== "object" && typeof value !== "function")
		)
			throw invalidClient();
		const request = findDataProperty(value, "request");
		if (typeof request !== "function") throw invalidClient();
		const baseUrl = findDataProperty(value, "baseUrl");
		if (baseUrl !== undefined && typeof baseUrl !== "string")
			throw invalidClient();
		return {
			request: Function.prototype.bind.call(
				request,
				value,
			) as AttachmentsRequestClient["request"],
			...(baseUrl === undefined ? {} : { baseUrl }),
		};
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw invalidClient();
	}
}

function findDataProperty(value: object, key: string): unknown {
	let current: object | null = value;
	while (current !== null && current !== Object.prototype) {
		const descriptor = Object.getOwnPropertyDescriptor(current, key);
		if (descriptor) {
			if (descriptor.get || descriptor.set) throw invalidClient();
			return descriptor.value;
		}
		current = Object.getPrototypeOf(current) as object | null;
	}
	return undefined;
}

function requestControls(
	options: AttachmentsServiceOptions,
): AttachmentRequestControls {
	const request = readDataProperty(options, "request").value;
	const controls = readDataProperty(options, "controls").value;
	return {
		...(request as AttachmentRequestControls | undefined),
		...(controls as AttachmentRequestControls | undefined),
		...(readDataProperty(options, "headers").present
			? {
					headers: readDataProperty(options, "headers")
						.value as AttachmentRequestControls["headers"],
				}
			: {}),
		...(readDataProperty(options, "timeoutMs").present
			? { timeoutMs: readDataProperty(options, "timeoutMs").value as number }
			: {}),
		...(readDataProperty(options, "signal").present
			? { signal: readDataProperty(options, "signal").value as AbortSignal }
			: {}),
		...(readDataProperty(options, "maxRetries").present
			? { maxRetries: readDataProperty(options, "maxRetries").value as number }
			: {}),
		...(readDataProperty(options, "maxRetryDelayMs").present
			? {
					maxRetryDelayMs: readDataProperty(options, "maxRetryDelayMs")
						.value as number,
				}
			: {}),
	};
}

function readRetryCount(options: AttachmentsServiceOptions): number {
	const retries = requestControls(options).maxRetries;
	if (retries === undefined) return DEFAULT_MAX_READ_RETRIES;
	if (!Number.isSafeInteger(retries) || retries < 0) {
		throw new CliError(
			"maxRetries must be a non-negative integer.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return Math.min(retries, DEFAULT_MAX_READ_RETRIES);
}

function copySharedOptions(
	options: AttachmentsServiceOptions,
): AttachmentsServiceOptions {
	const result: Record<string, unknown> = {};
	for (const key of SHARED_KEYS) {
		const item = readDataProperty(options, key);
		if (item.present) result[key] = item.value;
	}
	return result as AttachmentsServiceOptions;
}

function assertServiceOptions(
	value: unknown,
	label: string,
	allowed: readonly string[],
): asserts value is Record<string, unknown> {
	assertPlainDataRecord(value, label);
	rejectUnknownKeys(value, allowed, label);
	for (const name of ["request", "controls"] as const) {
		const nested = readDataProperty(value, name);
		if (!nested.present || nested.value === undefined) continue;
		assertPlainDataRecord(nested.value, `${label}.${name}`);
		rejectUnknownKeys(nested.value, REQUEST_KEYS, `${label}.${name}`);
		const headers = readDataProperty(nested.value, "headers");
		if (headers.present) assertSafeHeaders(headers.value);
	}
	const headers = readDataProperty(value, "headers");
	if (headers.present) assertSafeHeaders(headers.value);
	const config = readDataProperty(value, "config");
	if (config.present && config.value !== undefined) {
		assertPlainDataRecord(config.value, `${label}.config`);
	}
}

function assertSafeHeaders(value: unknown): void {
	if (value === undefined) return;
	if (value instanceof Headers) {
		if (!isValidTrackerHeaders(value)) throw invalidHeaders();
		return;
	}
	if (Array.isArray(value)) {
		if (Object.getPrototypeOf(value) !== Array.prototype)
			throw invalidHeaders();
		const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
		if (!Number.isSafeInteger(length) || length < 0) throw invalidHeaders();
		for (const key of Reflect.ownKeys(value)) {
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (descriptor?.get || descriptor?.set || key === Symbol.iterator)
				throw invalidHeaders();
		}
		for (let index = 0; index < length; index += 1) {
			const pair = Object.getOwnPropertyDescriptor(value, String(index))?.value;
			if (!isDenseHeaderTuple(pair)) throw invalidHeaders();
		}
		if (!isValidTrackerHeaders(value)) throw invalidHeaders();
		return;
	}
	if (
		value === null ||
		typeof value !== "object" ||
		(Object.getPrototypeOf(value) !== Object.prototype &&
			Object.getPrototypeOf(value) !== null)
	)
		throw invalidHeaders();
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (
			descriptor?.get ||
			descriptor?.set ||
			typeof key !== "string" ||
			typeof descriptor?.value !== "string"
		)
			throw invalidHeaders();
	}
	if (!isValidTrackerHeaders(value)) throw invalidHeaders();
}

function isDenseHeaderTuple(value: unknown): boolean {
	if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
		return false;
	const length = Object.getOwnPropertyDescriptor(value, "length");
	if (
		length === undefined ||
		!Object.hasOwn(length, "value") ||
		length.value !== 2
	)
		return false;
	for (const key of Reflect.ownKeys(value)) {
		if (key !== "length" && key !== "0" && key !== "1") return false;
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor === undefined || !Object.hasOwn(descriptor, "value"))
			return false;
	}
	const first = Object.getOwnPropertyDescriptor(value, "0");
	const second = Object.getOwnPropertyDescriptor(value, "1");
	return (
		first !== undefined &&
		Object.hasOwn(first, "value") &&
		typeof first.value === "string" &&
		second !== undefined &&
		Object.hasOwn(second, "value") &&
		typeof second.value === "string"
	);
}

function invalidHeaders(): CliError {
	return new CliError("Attachment headers are invalid.", 1, "INVALID_ARGUMENT");
}

function normalizeLimit(value: unknown): number {
	if (value === undefined) return DEFAULT_ATTACHMENT_LIMIT;
	if (
		!Number.isSafeInteger(value) ||
		(value as number) < 1 ||
		(value as number) > DEFAULT_ATTACHMENT_LIMIT
	) {
		throw new CliError(
			"Attachment limit must be an integer from 1 to 1000.",
			1,
			"INVALID_ARGUMENT",
		);
	}
	return value as number;
}

function invalidClient(): CliError {
	return new CliError(
		"Injected attachments client must expose a callable request method.",
		1,
		"INVALID_ARGUMENT",
	);
}
function invalidResponse(): CliError {
	return new CliError(
		"Tracker attachment response was invalid.",
		1,
		"API_ERROR",
	);
}

export type { Attachment } from "./schemas.ts";
