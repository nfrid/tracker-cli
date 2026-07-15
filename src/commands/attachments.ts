import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTrackerConfig } from "../config.ts";
import { CliError } from "../errors.ts";
import { TrackerClient } from "../tracker/client.ts";
import type { JsonObject } from "../tracker/schemas.ts";
import type { Command } from "./types.ts";

const ATTACHMENT_MARKDOWN_PATTERN =
	/!\[(?<name>[^\]]*)\]\((?<url>\/ajax\/v2\/attachments\/(?<id>\d+)[^\s)]*)(?:\s+=\d+x\d+)?\)/g;

export const attachmentsCommand: Command = {
	name: "attachments",
	description:
		"Download issue description/comment attachments to a temp directory.",
	usage: "tracker-cli attachments <issue-key> [--dir <path>]",
	async run(args, context) {
		const { issueKey, dir } = await parseAttachmentsArgs(args);
		const config = getTrackerConfig();
		const tracker = new TrackerClient(config);
		const issue = await tracker.getIssueWithComments(issueKey);
		const attachments = extractAttachments(issue);

		if (attachments.length === 0) {
			context.stdout.write("No attachment links found.\n");
			return;
		}

		const outputDir =
			dir ?? (await mkdtemp(join(tmpdir(), "tracker-attachments-")));
		await Bun.write(join(outputDir, ".keep"), "");

		const files: JsonObject[] = [];

		for (const attachment of attachments) {
			const { response, filename: downloadedFilename } =
				await downloadAttachment(tracker, attachment);
			const filename = sanitizeFilename(
				readContentDispositionFilename(response.headers) ??
					downloadedFilename ??
					attachment.name ??
					`attachment-${attachment.id}`,
			);
			const path = join(outputDir, ensureExtension(filename, response.headers));
			await Bun.write(path, await response.arrayBuffer());
			files.push({ id: attachment.id, path });
		}

		context.stdout.write(
			`${JSON.stringify({ directory: outputDir, files }, null, 2)}\n`,
		);
	},
};

type AttachmentLink = {
	id: string;
	name?: string;
	url: string;
};

async function parseAttachmentsArgs(args: string[]): Promise<{
	issueKey: string;
	dir?: string;
}> {
	const issueKey = args[0];

	if (!issueKey) {
		throw new CliError(`Missing issue key. Usage: ${attachmentsCommand.usage}`);
	}

	let dir: string | undefined;
	const remainingArgs = args.slice(1);

	for (let index = 0; index < remainingArgs.length; index += 1) {
		const arg = remainingArgs[index];

		if (arg === "--dir") {
			const value = remainingArgs[index + 1];

			if (!value) {
				throw new CliError(
					`Missing value for --dir. Usage: ${attachmentsCommand.usage}`,
				);
			}

			dir = value;
			index += 1;
			continue;
		}

		if (arg?.startsWith("--dir=")) {
			dir = arg.slice("--dir=".length);
			continue;
		}

		throw new CliError(
			`Unexpected argument: ${arg}. Usage: ${attachmentsCommand.usage}`,
		);
	}

	return { issueKey, dir };
}

function extractAttachments(issue: JsonObject): AttachmentLink[] {
	const texts = [
		issue.description,
		...(Array.isArray(issue.comments)
			? issue.comments.map((comment) =>
					isJsonObject(comment) ? comment.text : undefined,
				)
			: []),
	].filter((text): text is string => typeof text === "string");
	const seen = new Set<string>();
	const attachments: AttachmentLink[] = [];

	for (const text of texts) {
		for (const match of text.matchAll(ATTACHMENT_MARKDOWN_PATTERN)) {
			const { id, name, url } = match.groups ?? {};

			if (!id || !url || seen.has(id)) {
				continue;
			}

			seen.add(id);
			attachments.push({ id, name: name || undefined, url });
		}
	}

	return attachments;
}

async function downloadAttachment(
	tracker: TrackerClient,
	attachment: AttachmentLink,
): Promise<{ response: Response; filename?: string }> {
	const candidates = [
		`/attachments/${attachment.id}`,
		`/attachments/${attachment.id}/download`,
		attachment.url.replace(/^\/ajax\/v2/, ""),
	];
	let lastError: unknown;

	for (const path of candidates) {
		try {
			const response = await tracker.getRaw(path, {}, { Accept: "*/*" });

			if (isJsonResponse(response)) {
				const metadata = await response.clone().json();

				if (isJsonObject(metadata) && typeof metadata.content === "string") {
					return {
						response: await tracker.getRaw(
							metadata.content,
							{},
							{ Accept: "*/*" },
						),
						filename:
							typeof metadata.name === "string" ? metadata.name : undefined,
					};
				}
			}

			return { response };
		} catch (error) {
			lastError = error;
		}
	}

	throw (
		lastError ?? new CliError(`Failed to download attachment ${attachment.id}`)
	);
}

function isJsonResponse(response: Response): boolean {
	return (
		response.headers.get("content-type")?.includes("application/json") ?? false
	);
}

function readContentDispositionFilename(headers: Headers): string | undefined {
	const value = headers.get("content-disposition");
	const match = value?.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);

	return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

function sanitizeFilename(filename: string): string {
	return filename.replaceAll("/", "_").replaceAll("\\0", "_");
}

function ensureExtension(filename: string, headers: Headers): string {
	if (/\.[a-z0-9]{2,5}$/i.test(filename)) {
		return filename;
	}

	const contentType = headers.get("content-type")?.split(";")[0];
	const extension =
		contentType === "image/png"
			? ".png"
			: contentType === "image/jpeg"
				? ".jpg"
				: contentType === "image/gif"
					? ".gif"
					: undefined;

	return extension ? `${filename}${extension}` : filename;
}

function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
