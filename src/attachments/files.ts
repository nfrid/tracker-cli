import { mkdir, mkdtemp, open, realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CliError } from "../errors.ts";
import {
	ensureExtension,
	readContentDispositionFilename,
	sanitizeFilename,
} from "./filenames.ts";

export async function makeAttachmentDirectory(dir?: string): Promise<string> {
	const requested =
		dir ?? (await mkdtemp(join(tmpdir(), "tracker-attachments-")));
	try {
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
		if (!isAlreadyExists(error)) throw error;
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
	try {
		if (response.body) {
			const reader = response.body.getReader();
			try {
				while (true) {
					const chunk = await reader.read();
					if (chunk.done) break;
					if (chunk.value) await target.handle.write(chunk.value);
				}
			} finally {
				reader.releaseLock();
			}
		} else {
			await target.handle.write(new Uint8Array(await response.arrayBuffer()));
		}
		completed = true;
	} finally {
		await target.handle.close();
		if (!completed) {
			await unlink(target.path).catch(() => undefined);
		}
	}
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
		if (path !== root && !path.startsWith(`${root}/`)) {
			throw new CliError(
				"Attachment filename escaped its output directory.",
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
	if (dot <= 0) return `${filename} (${index})`;
	return `${filename.slice(0, dot)} (${index})${filename.slice(dot)}`;
}

function isAlreadyExists(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === "EEXIST"
	);
}
