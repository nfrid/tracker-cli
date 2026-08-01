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
tracker-cli attachments list BTB-123 --limit 20 --json
tracker-cli attachments upload BTB-123 --file ./report.pdf --filename report.pdf
tracker-cli attachments upload-temp --file ./report.pdf --dry-run --json
tracker-cli attachments download BTB-123 42 --dir ./downloads
tracker-cli attachments delete BTB-123 42 --confirm
tracker-cli config show --json
tracker-cli config check
tracker-cli search --queue BTB --status Open --limit 20
tracker-cli search --query 'Queue: BTB OR Status: Open' --fields key,summary
tracker-cli search --queue BTB --count
tracker-cli create --summary "Investigate alert" --queue BTB --tag triage
tracker-cli create --summary "Preview issue" --field estimate:=3 --dry-run --json
tracker-cli update BTB-123 --summary "Updated alert" --tag triage
tracker-cli update BTB-123 --unset assignee --clear-tags --dry-run
tracker-cli comments list BTB-123 --limit 20 --expand html
tracker-cli comments add BTB-123 --text "Progress update" --notify-followers
tracker-cli comments add BTB-123 --text "Do not follow this issue" --no-notify-followers
tracker-cli comments edit BTB-123 42 --text-file ./comment.txt --dry-run --json
tracker-cli comments delete BTB-123 42 --confirm
tracker-cli worklogs list BTB-123 --limit 20
tracker-cli worklogs search --created-by alice --from 2026-01-01T00:00:00Z
tracker-cli worklogs add BTB-123 --start 2026-01-01T09:00:00+0300 --duration PT2H --comment "Investigation"
tracker-cli worklogs edit BTB-123 42 --duration PT1H --comment-file ./worklog.txt --dry-run
tracker-cli worklogs delete BTB-123 42 --confirm
tracker-cli links list BTB-123 --limit 20
tracker-cli links add BTB-123 --relationship relates --linked-issue BTB-456
tracker-cli links delete BTB-123 42 --confirm
tracker-cli links add BTB-123 --relationship depends\ on --linked-issue BTB-456 --dry-run --json
tracker-cli checklist list BTB-123 --limit 20
tracker-cli checklist add BTB-123 --text "Verify alert routing" --unchecked
tracker-cli checklist add BTB-123 --text-file ./check.txt --deadline 2026-01-01T09:00:00+0300 --deadline-type date
tracker-cli checklist edit BTB-123 item-42 --checked --dry-run --json
tracker-cli checklist delete BTB-123 item-42 --confirm
tracker-cli checklist clear BTB-123 --confirm
tracker-cli sprints list --board-id 42 --limit 20
tracker-cli sprints get 3
tracker-cli sprints replace BTB-123 --sprint 3 --sprint 2 --dry-run
tracker-cli sprints clear BTB-123 --confirm
tracker-cli transitions BTB-123 --json
tracker-cli status BTB-123 review --resolution fixed
tracker-cli --format table search --queue BTB --limit 20
tracker-cli config show --format pretty --no-color
```

`list`, `upload`, `upload-temp`, `download`, and `delete` are reserved attachment
operation names; use the official subcommands when an issue key matches one.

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
  listComments,
  addComment,
  editComment,
  deleteComment,
  listAttachments,
  uploadAttachment,
  uploadTemporaryAttachment,
  downloadAttachment,
  deleteAttachment,
  listWorklogs,
  searchWorklogs,
  addWorklog,
  editWorklog,
  deleteWorklog,
  listIssueLinks,
  addIssueLink,
  deleteIssueLink,
  buildListIssueLinksRequest,
  listChecklistItems,
  addChecklistItem,
  editChecklistItem,
  deleteChecklistItem,
  clearChecklist,
  buildEditChecklistPlan,
  buildAddIssueLinkRequest,
  buildDeleteIssueLinkRequest,
  listBoardSprints,
  getSprint,
  replaceIssueSprints,
  clearIssueSprints,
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
const comments = await listComments("BTB-123", { limit: 50, expand: "html" });
const added = await addComment("BTB-123", { text: "Progress update" });
const edited = await editComment("BTB-123", "42", {
  text: "Corrected update",
});
await deleteComment("BTB-123", "42");
const attachments = await listAttachments("BTB-123", { limit: 50 });
const uploaded = await uploadAttachment("BTB-123", Bun.file("./report.pdf"), {
  filename: "report.pdf",
});
const temporary = await uploadTemporaryAttachment(Bun.file("./report.pdf"));
const downloaded = await downloadAttachment("BTB-123", "42", {
  dir: "./downloads",
});
await deleteAttachment("BTB-123", "42");
const worklogs = await listWorklogs("BTB-123", { limit: 20 });
const searchedWorklogs = await searchWorklogs({ createdBy: "alice" });
const addedWorklog = await addWorklog("BTB-123", {
  start: "2026-01-01T09:00:00+0300",
  duration: "PT2H",
  comment: "Investigation",
});
await editWorklog("BTB-123", "42", { duration: "PT1H" });
await deleteWorklog("BTB-123", "42");
const links = await listIssueLinks("BTB-123", { limit: 20 });
const related = await addIssueLink("BTB-123", {
  relationship: "relates",
  issue: "BTB-456",
});
await deleteIssueLink("BTB-123", String(related.id));
const linkRequest = buildAddIssueLinkRequest("BTB-123", {
  relationship: "depends on",
  issue: "BTB-456",
});
const checklist = await listChecklistItems("BTB-123", { limit: 100 });
await addChecklistItem("BTB-123", { text: "Verify alert routing", checked: false });
await editChecklistItem("BTB-123", "item-42", { checked: true });
await deleteChecklistItem("BTB-123", "item-42");
await clearChecklist("BTB-123");
const editPlan = buildEditChecklistPlan("BTB-123", "item-42", {
  text: "Updated text",
});
const sprints = await listBoardSprints(42, { limit: 20 });
const sprint = await getSprint("3");
await replaceIssueSprints("BTB-123", ["3", "2"]);
await clearIssueSprints("BTB-123");
```

Issue-link relationships are the official v3 values (`relates`, `is dependent
by`, `depends on`, `is subtask for`, `is parent task for`, `duplicates`, `is
duplicated by`, `is epic of`, and `has epic`). The returned `direction` and
linked `object` describe the relationship from the requested issue. Link IDs
are opaque and must be supplied to `deleteIssueLink` (or `links delete`).

Worklog timestamps use extended ISO calendar datetimes; starts require `Z` or a
numeric timezone (`+0300` or `+03:00`), while search bounds may omit one.
Durations preserve their exact ISO-8601 spelling and must be positive and
non-zero. Tracker treats one week as 5 business days and one day as 8 business
hours, and may normalize returned durations; request duration strings and
worklog timestamps remain exact. Week durations such as `P6W` are not converted
by this client.

`getIssue` returns filtered Tracker JSON. Structured search defaults to
unresolved issues; use `query` for raw TQL and `closed: true` for resolved
issues. `formatIssue` applies the CLI's human-oriented shaping. `downloadIssueAttachments` mirrors `attachments`. The
CLI bin remains available for direct and agent workflows.

Checklist list requests use the exact collection path without invented pagination
query parameters; the client validates one response, applies the requested local
limit, and caps reads at 1,000. The CLI omits redundant `textHtml` from checklist
list output while the programmatic client preserves it and all other unknown fields
for full-array edit round trips. Checklist item deadlines require an exact calendar
datetime with a timezone and one of `date` or `quarter`; the spelling is preserved.
Checklist edits use a
read-then-replace PATCH whose body must contain every checklist item, preserving
unknown fields and order. This necessarily has a concurrent-edit race between
the GET and PATCH. `checklist edit --dry-run` therefore prints the GET and an
honest full-array transform plan rather than pretending to know the PATCH body.

Sprints use the official v3 board and sprint endpoints. `sprints list` performs
one GET and applies `--limit` locally (default 100, maximum 1,000) without adding
query pagination. `--board-id` resolves from the CLI, environment, or nearest
`.tracker.json`; replacing requires one or more unique `--sprint` values, while
`clear` requires `--confirm` unless `--dry-run` is used. Both mutations support
exact request dry-runs.

The sprint API exposes `listBoardSprints`, `getSprint`, `replaceIssueSprints`, and
`clearIssueSprints`; sprint mutations should be used only when the caller has
explicitly selected the intended issue and sprint IDs.

Integration tests are credential-gated and read-only by default. Run the
read-only probe with `TRACKER_INTEGRATION=1` and
`TRACKER_INTEGRATION_ISSUE=BTB-123`, then run `bun run integration`; it skips
without the explicit issue key and never prints
issue data or credentials. Credentials require `YANDEX_TRACKER_TOKEN` plus
`YANDEX_TRACKER_ORG_ID` or `YANDEX_TRACKER_CLOUD_ORG_ID`. Live mutation
integration additionally requires `TRACKER_INTEGRATION_MUTATIONS=1` and a
designated `TRACKER_INTEGRATION_QUEUE`; the probe itself never mutates.
Ordinary unit tests never make live Tracker calls.

The output helpers and stable JSON error codes are also exported for callers
that need to consume the same contract in-process. The transport foundation
exports `buildTrackerUrl` with explicit `v2`/`v3` selection, raw `FormData` and
`Blob` request support, opaque identifier encoding, and callback-driven cursor
and `Link` pagination primitives. Pagination callbacks receive only validated
same-origin Tracker links. Comments and attachments use the official v3 API;
`addComment` and `editComment` accept text plus optional markup and attachment IDs,
while `deleteComment` and `deleteAttachment` return `null` for documented 204
responses. Attachment uploads use lazy `Blob`/`Bun.file` multipart bodies;
downloaded files are written exclusively with collision-safe names.

## Implementation roadmap

See [docs/implementation-plan.md](docs/implementation-plan.md) for the phased
search, mutation, workflow, and compatibility plan.

## Scripts

- `bun run typecheck` — TypeScript validation
- `bun run lint` — Biome linting
- `bun run format` — Biome formatting check
- `bun run check` — full validation
- `bun run check:fix` — apply safe Biome fixes
