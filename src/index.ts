#!/usr/bin/env bun

const HELP_TEXT = `tracker-cli

A Bun-powered CLI for extracting and refining Yandex Tracker ticket data.

Usage:
  tracker-cli --help
  tracker-cli --version

Environment:
  YANDEX_TRACKER_ORG_ID   Yandex Tracker organization ID
  YANDEX_TRACKER_TOKEN    OAuth or IAM token for Yandex Tracker API
`;

function main(args: string[]): void {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP_TEXT);
		return;
	}

	if (args.includes("--version") || args.includes("-v")) {
		console.log("0.1.0");
		return;
	}

	console.log("tracker-cli is ready. Run `tracker-cli --help` for usage.");
}

main(Bun.argv.slice(2));
