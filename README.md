# tracker-cli

A Bun-powered TypeScript CLI for extracting and refining Yandex Tracker ticket
data.

## Requirements

- [Bun](https://bun.sh/) 1.3+

## Install

```bash
bun install
```

## Run

```bash
bun start -- --help
```

Or directly:

```bash
bun run src/bin.ts --help
```

Or link the bin script and run it instead:

```bash
bun link # one time only
tracker-cli --help
```

## Configuration

Create `.env` from `.env.example` and provide Yandex Tracker credentials:

- `YANDEX_TRACKER_TOKEN` — OAuth or IAM token
- `YANDEX_TRACKER_TOKEN_TYPE` — `oauth` (default) or `iam`
- `YANDEX_TRACKER_ORG_ID` — organization ID for `X-Org-ID`
- `YANDEX_TRACKER_CLOUD_ORG_ID` — optional cloud organization ID for
  `X-Cloud-Org-ID`

## Programmatic API

Import the package entry point for in-process use:

```ts
import {
  getIssue,
  formatIssue,
  downloadIssueAttachments,
  loadTrackerEnv,
  TrackerClient,
  getTrackerConfig,
} from "tracker-cli";

await loadTrackerEnv();
const issue = await getIssue("BTB-123", {
  fields: ["summary", "description", "comments", "mergeRequests"],
});
const formatted = formatIssue(issue);
```

`getIssue` returns filtered Tracker JSON. `formatIssue` applies the CLI's
human-oriented shaping. `downloadIssueAttachments` mirrors `attachments`. The
CLI bin remains available for direct and agent workflows.

## Implementation roadmap

See [docs/implementation-plan.md](docs/implementation-plan.md) for the phased
search, mutation, workflow, and compatibility plan.

## Scripts

- `bun run typecheck` — TypeScript validation
- `bun run lint` — Biome linting
- `bun run format` — Biome formatting check
- `bun run check` — full validation
- `bun run check:fix` — apply safe Biome fixes
