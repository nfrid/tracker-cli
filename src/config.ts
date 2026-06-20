import { z } from "zod";

const DEFAULT_TRACKER_BASE_URL = "https://api.tracker.yandex.net/v2";

const trackerConfigEnvSchema = z
	.object({
		YANDEX_TRACKER_BASE_URL: z
			.string()
			.trim()
			.min(1)
			.default(DEFAULT_TRACKER_BASE_URL),
		YANDEX_TRACKER_TOKEN: z
			.string()
			.trim()
			.min(1, "YANDEX_TRACKER_TOKEN is required"),
		YANDEX_TRACKER_TOKEN_TYPE: z
			.string()
			.trim()
			.toLowerCase()
			.pipe(
				z.enum(["oauth", "iam"], {
					error:
						'Unsupported YANDEX_TRACKER_TOKEN_TYPE. Expected "oauth" or "iam".',
				}),
			)
			.default("oauth"),
		YANDEX_TRACKER_ORG_ID: z.string().trim().min(1).optional(),
		YANDEX_TRACKER_CLOUD_ORG_ID: z.string().trim().min(1).optional(),
	})
	.refine(
		(env) => env.YANDEX_TRACKER_ORG_ID || env.YANDEX_TRACKER_CLOUD_ORG_ID,
		{
			message:
				"YANDEX_TRACKER_ORG_ID or YANDEX_TRACKER_CLOUD_ORG_ID is required",
			path: ["YANDEX_TRACKER_ORG_ID"],
		},
	);

export type TrackerConfig = z.output<typeof trackerConfigSchema>;
export type TrackerAuthType = TrackerConfig["authType"];

type Environment = Record<string, string | undefined>;

const trackerConfigSchema = trackerConfigEnvSchema.transform((env) => ({
	baseUrl: env.YANDEX_TRACKER_BASE_URL,
	token: env.YANDEX_TRACKER_TOKEN,
	authType: env.YANDEX_TRACKER_TOKEN_TYPE,
	orgId: env.YANDEX_TRACKER_ORG_ID,
	cloudOrgId: env.YANDEX_TRACKER_CLOUD_ORG_ID,
}));

export function getTrackerConfig(env: Environment = Bun.env): TrackerConfig {
	return trackerConfigSchema.parse(env);
}
