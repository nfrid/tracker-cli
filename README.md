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

Use `--json` before or after a command to receive a versioned envelope. Human-readable output is selected automatically (`table` for TTY arrays and `pretty` for TTY objects); non-TTY output remains indented JSON. Use `--format pretty|table|json|auto` to select it explicitly and `--color`/`--no-color` to control syntax coloring. `--json` and `--format` are mutually exclusive.

```bash
tracker-cli --json issue BTB-123
tracker-cli issue BTB-123 --json --raw
tracker-cli attachments BTB-123 --json
tracker-cli config show --json
tracker-cli config check
tracker-cli search --queue BTB --status Open --limit 20
tracker-cli search --query 'Queue: BTB OR Status: Open' --fields key,summary
tracker-cli search --queue BTB --count
tracker-cli create --summary "Investigate alert" --queue BTB --tag triage
tracker-cli create --summary "Preview issue" --field estimate:=3 --dry-run --json
tracker-cli update BTB-123 --summary "Updated alert" --tag triage
tracker-cli update BTB-123 --unset assignee --clear-tags --dry-run
tracker-cli transitions BTB-123 --json
tracker-cli status BTB-123 review --resolution fixed
tracker-cli --format table search --queue BTB --limit 20
tracker-cli config show --format pretty --no-color
```

Success responses have the shape `{ "schemaVersion": 1, "ok": true, "data": ... }`;
expected failures use `{ "schemaVersion": 1, "ok": false, "error": { "code", "message" } }`.
Without `--json`, workflow responses remain serialized JSON in non-TTY mode;
TTY output uses the selected human format. `--format json` is unwrapped indented
JSON, while `--json` always keeps the versioned envelope. Existing default
attachment output remains unchanged (`No attachment links found.`). An empty
status execution is printed as `null`.

## Configuration

Create `.env` from `.env.example` and provide Yandex Tracker credentials:

- `YANDEX_TRACKER_TOKEN` — OAuth or IAM token
- `YANDEX_TRACKER_TOKEN_TYPE` — `oauth` (default) or `iam`
- `YANDEX_TRACKER_ORG_ID` — organization ID for `X-Org-ID`
- `YANDEX_TRACKER_CLOUD_ORG_ID` — optional cloud organization ID for
  `X-Cloud-Org-ID`

Non-secret defaults can be stored in the nearest-parent `.tracker.json`:

```json
{
  "queue": "BTB",
  "boardId": 42,
  "statusMap": { "review": "readyForReview" }
}
```

Only `queue`, `boardId`, and `statusMap` are accepted in that file; credentials
must remain in environment variables. Values resolve field-by-field in
CLI options, environment variables (`YANDEX_TRACKER_QUEUE`,
`YANDEX_TRACKER_BOARD_ID`, `YANDEX_TRACKER_STATUS_MAP`), project file, and
default order. Inspect the sanitized result with `tracker-cli config show`
and validate credentials with `tracker-cli config check`. Use `--json` for the
versioned output envelope.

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
  searchIssues,
  countIssues,
  buildCreateRequest,
  createIssue,
  buildUpdateRequest,
  updateIssue,
  listTransitions,
  setIssueStatus,
  buildTransitionRequest,
} from "tracker-cli";

await loadTrackerEnv();
const issue = await getIssue("BTB-123", {
  fields: ["summary", "description", "comments", "mergeRequests"],
});
const formatted = formatIssue(issue);
const openIssues = await searchIssues({ queue: "BTB", limit: 20 });
const issueCount = await countIssues({ queue: "BTB", status: "Open" });
const request = buildCreateRequest({ summary: "New issue", queue: "BTB" });
const created = await createIssue({ summary: "New issue", queue: "BTB" });
const updateRequest = buildUpdateRequest("BTB-123", {
  summary: "Updated summary",
  unset: ["assignee"],
});
const updated = await updateIssue("BTB-123", { summary: "Updated summary" });
const available = await listTransitions("BTB-123");
const statusRequest = buildTransitionRequest("BTB-123", "close", "fixed");
const transitioned = await setIssueStatus("BTB-123", "closed", {
  resolution: "fixed",
});
```

`getIssue` returns filtered Tracker JSON. Structured search defaults to
unresolved issues; use `query` for raw TQL and `closed: true` for resolved
issues. `formatIssue` applies the CLI's human-oriented shaping. `downloadIssueAttachments` mirrors `attachments`. The
CLI bin remains available for direct and agent workflows.

The output helpers and stable JSON error codes are also exported for callers
that need to consume the same contract in-process. The transport foundation
exports `buildTrackerUrl` with explicit `v2`/`v3` selection, raw `FormData` and
`Blob` request support, opaque identifier encoding, and callback-driven cursor
and `Link` pagination primitives. Pagination callbacks receive only validated
same-origin Tracker links.

## Implementation roadmap

See [docs/implementation-plan.md](docs/implementation-plan.md) for the phased
search, mutation, workflow, and compatibility plan.

## Scripts

- `bun run typecheck` — TypeScript validation
- `bun run lint` — Biome linting
- `bun run format` — Biome formatting check
- `bun run check` — full validation
- `bun run check:fix` — apply safe Biome fixes
