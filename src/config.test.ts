import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	getTrackerConfig,
	resolveTrackerConfig,
	TrackerConfigError,
} from "./config.ts";

const emptyEnv = {
	YANDEX_TRACKER_BASE_URL: "https://tracker.example/v2",
	YANDEX_TRACKER_TOKEN: "secret-token",
	YANDEX_TRACKER_ORG_ID: "org-1",
};

describe("tracker configuration", () => {
	test("uses the nearest project without merging parent files", () => {
		const root = makeTempDirectory();
		try {
			const nested = join(root, "nested");
			mkdirSync(nested);
			writeFileSync(
				join(root, ".tracker.json"),
				JSON.stringify({ queue: "parent", boardId: 7 }),
			);
			writeFileSync(
				join(nested, ".tracker.json"),
				JSON.stringify({ queue: "child" }),
			);

			const result = resolveTrackerConfig({ cwd: nested, env: {} });
			expect(result.projectPath).toBe(join(nested, ".tracker.json"));
			expect(result.config.queue).toBe("child");
			expect(result.config.boardId).toBeUndefined();
			expect(result.sources.queue).toBe("project");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("uses the default status map source when the project omits it", () => {
		const root = makeTempDirectory();
		try {
			writeFileSync(join(root, ".tracker.json"), '{"queue":"BTB"}');
			const result = resolveTrackerConfig({ cwd: root, env: {} });
			expect(result.config.statusMap).toEqual({});
			expect(result.sources.statusMap).toBe("default");

			writeFileSync(
				join(root, ".tracker.json"),
				'{"queue":"BTB","statusMap":{}}',
			);
			const explicit = resolveTrackerConfig({ cwd: root, env: {} });
			expect(explicit.config.statusMap).toEqual({});
			expect(explicit.sources.statusMap).toBe("project");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("reports a dangling nearest project symlink without falling back", () => {
		if (process.platform === "win32") return;
		const root = makeTempDirectory();
		try {
			const nested = join(root, "nested");
			mkdirSync(nested);
			const parentConfig = join(root, ".tracker.json");
			writeFileSync(parentConfig, '{"queue":"parent"}');
			const nearest = join(nested, ".tracker.json");
			symlinkSync(join(nested, "missing.json"), nearest);

			try {
				resolveTrackerConfig({ cwd: nested, env: {} });
				throw new Error("expected dangling symlink error");
			} catch (error) {
				expect(error).toBeInstanceOf(TrackerConfigError);
				expect((error as Error).message).toContain(nearest);
				expect((error as Error).message).not.toContain("parent");
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("resolves fields independently and trims values", () => {
		const root = makeTempDirectory();
		try {
			writeFileSync(
				join(root, ".tracker.json"),
				JSON.stringify({
					queue: "project",
					boardId: 1,
					statusMap: { review: "ready" },
				}),
			);
			const result = resolveTrackerConfig({
				cwd: root,
				env: {
					YANDEX_TRACKER_QUEUE: " environment ",
					YANDEX_TRACKER_BOARD_ID: "2",
					YANDEX_TRACKER_STATUS_MAP: '{"review":"done"}',
				},
				cli: { queue: " cli " },
			});
			expect(result.config.queue).toBe("cli");
			expect(result.config.boardId).toBe(2);
			expect(result.config.statusMap).toEqual({ review: "done" });
			expect(result.sources).toMatchObject({
				queue: "cli",
				boardId: "environment",
				statusMap: "environment",
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("rejects unknown project keys and includes only its absolute path", () => {
		const root = makeTempDirectory();
		try {
			const path = join(root, ".tracker.json");
			writeFileSync(path, JSON.stringify({ token: "secret-token" }));
			try {
				resolveTrackerConfig({ cwd: root, env: {} });
				throw new Error("expected configuration error");
			} catch (error) {
				expect(error).toBeInstanceOf(TrackerConfigError);
				expect((error as Error).message).toContain(path);
				expect((error as Error).message).not.toContain("secret-token");
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("reports malformed JSON at the nearest absolute path", () => {
		const root = makeTempDirectory();
		try {
			const path = join(root, ".tracker.json");
			writeFileSync(path, '{"queue":');
			expect(() => resolveTrackerConfig({ cwd: root, env: {} })).toThrow(
				new TrackerConfigError(`Invalid project configuration at ${path}`, {
					exposeMessage: true,
				}),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps legacy authenticated configuration and rejects invalid env values", () => {
		expect(getTrackerConfig(emptyEnv)).toMatchObject({
			baseUrl: emptyEnv.YANDEX_TRACKER_BASE_URL,
			token: emptyEnv.YANDEX_TRACKER_TOKEN,
			orgId: emptyEnv.YANDEX_TRACKER_ORG_ID,
			statusMap: {},
		});
		expect(() =>
			resolveTrackerConfig({
				env: { YANDEX_TRACKER_QUEUE: " " },
			}),
		).toThrow(TrackerConfigError);
	});

	test("classifies invalid CLI overrides as argument errors", () => {
		for (const cli of [
			{ boardId: "nope" },
			{ queue: "" },
			{ statusMap: "not-json" },
		]) {
			try {
				resolveTrackerConfig({ cwd: "/tmp", env: {}, cli });
				throw new Error("expected CLI configuration error");
			} catch (error) {
				expect(error).toMatchObject({ code: "INVALID_ARGUMENT" });
				expect(error).not.toBeInstanceOf(TrackerConfigError);
			}
		}
	});
});

function makeTempDirectory(): string {
	return mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "tracker-cli-config-"));
}
