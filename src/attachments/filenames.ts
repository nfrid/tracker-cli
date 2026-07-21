export function readContentDispositionFilename(
	headers: Headers,
): string | undefined {
	const value = headers.get("content-disposition");
	const match = value?.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);

	return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

export function sanitizeFilename(filename: string): string {
	return filename.replaceAll("/", "_").replaceAll("\\0", "_");
}

export function ensureExtension(filename: string, headers: Headers): string {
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

function isJsonResponse(response: Response): boolean {
	return (
		response.headers.get("content-type")?.includes("application/json") ?? false
	);
}

export { isJsonResponse };
