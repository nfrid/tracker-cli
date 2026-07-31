import { mkdir, mkdtemp, open, realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CliError } from "../errors.ts";
import {
	ensureExtension,
	readContentDispositionFilename,
	sanitizeFilename,
} from "./filenames.ts";

export async function makeAttachmentDirectory(dir?: string): Promise<string> {
	try {
		const requested =
			dir ?? (await mkdtemp(join(tmpdir(), "tracker-attachments-")));
		await mkdir(requested, { recursive: true });
		return await realpath(requested);
	} catch {
		throw new CliError(
			"Attachment output directory is not usable.",
			1,
			"API_ERROR",
		);
	}
}

export async function createAttachmentMarker(directory: string): Promise<void> {
	try {
		const handle = await open(join(directory, ".keep"), "wx");
		await handle.close();
	} catch (error) {
		if (!isAlreadyExists(error))
			throw new CliError(
				"Attachment output directory is not usable.",
				1,
				"API_ERROR",
			);
	}
}

export type AttachmentWriter = {
	write(data: Uint8Array): Promise<unknown> | unknown;
};

/** Write all bytes even when the underlying writer performs a short write. */
export async function writeAll(
	writer: AttachmentWriter,
	data: Uint8Array,
): Promise<void> {
	let offset = 0;
	while (offset < data.byteLength) {
		const result = await writer.write(data.subarray(offset));
		const written =
			typeof result === "number" ? result : readBytesWritten(result);
		if (
			!Number.isSafeInteger(written) ||
			written <= 0 ||
			written > data.byteLength - offset
		) {
			throw new Error("short file write");
		}
		offset += written;
	}
}

/** Stream a response into a fresh file, never replacing an existing path. */
export async function writeAttachmentResponse(
	response: Response,
	directory: string,
	fallbackFilename: string,
): Promise<{ path: string; filename: string }> {
	const headerFilename = readContentDispositionFilename(response.headers);
	const filename = sanitizeFilename(headerFilename ?? fallbackFilename);
	const withExtension = sanitizeFilename(
		ensureExtension(filename, response.headers),
	);
	const target = await openUnique(directory, withExtension);
	let completed = false;
	let cancelReader: { cancel(): Promise<void> } | undefined;
	let releaseReader: (() => void) | undefined;
	let primaryError: unknown;
	try {
		if (response.body) {
			const reader = response.body.getReader();
			cancelReader = reader;
			releaseReader = () => reader.releaseLock();
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) break;
				if (chunk.value) await writeAll(target.handle, chunk.value);
			}
		} else {
			await writeAll(
				target.handle,
				new Uint8Array(await response.arrayBuffer()),
			);
		}
		completed = true;
	} catch (error) {
		primaryError = error;
	} finally {
		if (!completed && cancelReader)
			await cancelReader.cancel().catch(() => undefined);
		try {
			releaseReader?.();
		} catch {
			/* lock cleanup is best effort */
		}
		let closeFailed = false;
		try {
			await target.handle.close();
		} catch (error) {
			closeFailed = true;
			primaryError ??= error;
		}
		if (!completed || closeFailed)
			await unlink(target.path).catch(() => undefined);
	}
	if (primaryError !== undefined)
		throw new CliError(
			"Attachment download could not be written.",
			1,
			"API_ERROR",
		);
	return { path: target.path, filename: withExtension };
}

async function openUnique(
	directory: string,
	filename: string,
): Promise<{ path: string; handle: Awaited<ReturnType<typeof open>> }> {
	const root = resolve(directory);
	for (let index = 0; index < 10_000; index += 1) {
		const candidate = index === 0 ? filename : addSuffix(filename, index);
		const path = resolve(join(root, candidate));
		const containment = relative(root, path);
		if (
			isAbsolute(containment) ||
			containment === ".." ||
			containment.startsWith(`..${sep}`)
		) {
			throw new CliError(
				"Attachment output file could not be created.",
				1,
				"API_ERROR",
			);
		}
		try {
			return { path, handle: await open(path, "wx") };
		} catch (error) {
			if (isAlreadyExists(error)) continue;
			throw new CliError(
				"Attachment output file could not be created.",
				1,
				"API_ERROR",
			);
		}
	}
	throw new CliError(
		"Attachment output directory has too many collisions.",
		1,
		"API_ERROR",
	);
}

function addSuffix(filename: string, index: number): string {
	const dot = filename.lastIndexOf(".");
	return dot <= 0
		? `${filename} (${index})`
		: `${filename.slice(0, dot)} (${index})${filename.slice(dot)}`;
}
function readBytesWritten(value: unknown): number {
	if (typeof value !== "object" || value === null || !("bytesWritten" in value))
		return 0;
	const bytes = (value as { bytesWritten?: unknown }).bytesWritten;
	return typeof bytes === "number" ? bytes : 0;
}
function isAlreadyExists(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "EEXIST"
	);
}
