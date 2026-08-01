# Tracker CLI implementation plan

## Goal

Evolve `tracker-cli` from a focused issue reader into a safe, agent-friendly
Yandex Tracker client with search, create, update, and workflow operations.
Keep the existing `issue`, `attachments`, and programmatic APIs compatible
while new capabilities are introduced incrementally.

## Design principles

- Keep command handlers independent from global process I/O and `process.exit()`.
- Keep the programmatic API usable without spawning the CLI.
- Validate API responses at runtime with Zod.
- Write machine-readable data to stdout and diagnostics to stderr.
- Never expose credentials in output or errors.
- Use pure request builders for dry runs and unit tests.
- Stop pagination as soon as the requested result limit is reached.
- Do not automatically retry mutations.

## Delivery phases

### Phase 0: Baseline and compatibility

Status: complete.

- Make `bun run check` pass before feature development.
- Add regression coverage for `issue`, `issue --raw`, field selection,
  `attachments`, argument errors, and stdout/stderr routing.
- Protect the public exports used by `mg`, including `getIssue`,
  `loadTrackerEnv`, and `TrackerApiError`.
- Preserve the current CLI output and public API.

Acceptance criteria:

- Existing behavior is captured by tests.
- `mg` continues to consume the in-process API.
- `mg verify -r tracker-cli` passes.

### Phase 1: HTTP request layer

Status: complete.

Introduce a shared request primitive supporting method, query, JSON body,
headers, response schema, timeout, and external abort signals. Build typed
methods for search, count, create, update, transitions, and resolutions on top.

- Normalize HTTP and response parsing errors.
- Add bounded `Retry-After` handling for safe read-only requests.
- Never automatically retry mutations.
- Keep endpoint-specific schemas outside command handlers.

Acceptance criteria:

- GET, POST, PATCH, empty responses, malformed JSON, timeout, abort, and common
  Tracker errors are covered by mocked-fetch tests.
- Credentials never appear in diagnostics.

### Phase 2: Output and error contract

Status: complete.

Add a versioned JSON envelope:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "data": {}
}
```

Errors use stable codes such as `INVALID_ARGUMENT`, `CONFIG_ERROR`,
`AUTH_ERROR`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `RATE_LIMIT`,
`TIMEOUT`, `API_ERROR`, and `INVALID_TRANSITION`.

Compatibility rules:

- Existing `tracker-cli issue KEY` output remains unchanged initially.
- `--json` selects the envelope; `--raw` controls the contents of `data`.
- JSON is written only to stdout; diagnostics are written only to stderr.
- New commands support `--json` from their first release.

### Phase 3: Safe project configuration

Status: complete.

Add a nearest-parent `.tracker.json` for non-secret defaults:

```json
{
  "queue": "BTB",
  "boardId": 42,
  "statusMap": {
    "review": "readyForReview"
  }
}
```

- Keep tokens exclusively in environment variables.
- Resolve values in CLI, environment, project config, default order.
- Report malformed config with its path instead of treating it as absent.
- Add `config show --json` with redacted credentials and `config check`.

Acceptance criteria:

- Project configuration is resolved synchronously from the nearest parent only,
  with strict non-secret schema validation and safe `CONFIG_ERROR` failures.
- CLI, environment, project, and default values resolve independently for each
  field; invalid present values never silently fall back.
- `config show` exposes only sanitized non-secret values and credential status;
  `config check` validates effective authentication.

### Phase 4: Search and count

Status: complete.

Add:

```text
tracker-cli search [filters]
tracker-cli search --query <TQL>
tracker-cli search --count
```

Supported filters initially include queue, assignee, status, sprint, closed
issues, sorting, fields, and limit.

- Structured filters and raw TQL are mutually exclusive.
- Escape structured values before constructing TQL.
- Use the Tracker count endpoint for `--count`.
- Stop pagination at `--limit` and enforce a safety cap.
- Export `searchIssues`, `countIssues`, and the pure search request builder.

### Phase 5: Create

Status: complete.

Add typed flags for summary, description, queue, type, priority, assignee,
parent, sprint, and tags, plus:

- `--description-file`;
- repeatable `--field key=value` for strings;
- repeatable `--field key:=json` for typed values;
- `--dry-run` using the same request builder as the live request.

Typed flags take precedence over generic fields. Dry runs must not perform any
HTTP request.

### Phase 6: Update

Status: complete.

Add typed updates, generic fields, description files, and dry runs. Reject an
empty update. Model clearing explicitly:

```text
tracker-cli update BTB-123 --unset assignee
tracker-cli update BTB-123 --unset sprint
tracker-cli update BTB-123 --clear-tags
```

Reject attempts to set and clear the same field in one invocation.

Acceptance criteria completed: pure PATCH request building, typed/generic
precedence, explicit clearing and collision validation, dry-run output without
configuration or network access, and live mutation error/timeout handling.

### Phase 7: Transitions and status

Status: complete.

Add:

```text
tracker-cli transitions BTB-123
tracker-cli status BTB-123 review
tracker-cli status BTB-123 closed --resolution fixed
```

Resolve canonical status aliases through project configuration, validate
available transitions before execution, and report available resolutions when
a workflow requires one. The `transitions` command performs one typed GET;
`status` performs the validated GET/optional resolutions GET/one POST sequence.
Official transition-array, legacy-object, and empty execute responses remain
compatible, while command output normalizes an empty response to `null`.

### Phase 8: Human-readable output

Status: complete.

The CLI now resolves `--format auto|json|pretty|table` once before command
execution, selecting deterministic pretty output for TTY objects/scalars and
TSV tables for TTY arrays. Non-TTY auto output remains the indented JSON
compatibility form. `--color` and `--no-color` gate syntax-only ANSI styling;
versioned `--json` envelopes and JSON output never contain ANSI. Output options
are validated before handlers, network calls, or mutations.

## Later capabilities

Keep each resource in its own module rather than growing a single all-purpose
client. Existing v2 issue operations remain compatible while new resource APIs
may select documented v3 endpoints explicitly. Safe reads retain bounded retry;
mutations and deletes are never retried automatically. Every list operation has
a limit and safety cap, every mutation supports a dry-run or an honest composite
plan, and destructive commands require explicit confirmation.

### Phase 9: Resource API foundation

Status: complete.

Add explicit v2/v3 URL selection without changing the existing base URL
contract, multipart `FormData`/`Blob` bodies, binary and empty responses,
cursor/`Link` pagination, opaque-ID validation, and resource-local command
registration. Preserve all existing request, timeout, retry, credential, and
public API behavior.

### Phase 10: Comments CRUD

Status: complete.

Add paginated v3 comment list plus add, edit, and confirmed delete commands.
Support exact text files, markup type, follower notification, and attachment
IDs. Preserve the existing `issue --fields comments` and merge-request comment
behavior. Mutations are never retried and destructive deletes require explicit
confirmation; dry-runs build the exact request without configuration or network
access.

### Phase 11: Attachments API

Status: complete.

Add official v3 attachment metadata listing, issue and temporary multipart
uploads, direct binary downloads, and confirmed deletion while retaining the
legacy markdown-linked downloader. Upload dry-runs stat only and print a
multipart plan without paths or bytes. Download and legacy writes use safe
exclusive files with sanitized names and deterministic collision suffixes.

### Phase 12: Worklogs

Status: complete.

Add issue worklog list, global search, add, edit, and confirmed delete. Validate
timestamps and ISO-8601 durations locally, cap all collections, preserve exact
API values in output, and never retry mutations.

### Phase 13: Issue links

Status: complete.

Add link list, relationship-validated add, and confirmed delete. Keep link IDs
and issue keys opaque and encoded, preserve direction and linked-object data,
and do not invent an edit operation absent from the official API.

### Phase 14: Checklists

Status: complete.

Add checklist list, add, edit, item delete, and confirmed clear against the
official v3 `checklistItems` endpoints. Items require `id`, `text`, and
`checked`; unknown JSON fields are preserved recursively. List reads use the
exact collection path without an invented pagination query, then apply the
local limit and cap the single response at 1,000 items. Add, delete, and clear
are single non-retried mutations.

Checklist edit is deliberately a GET followed by one PATCH. The PATCH body is
**the complete checklist item array**, even though the target item ID is also
present in the URL; callers and the CLI must not send only the changed item.
The exact builder accepts a validated caller snapshot and preserves item order,
unknown fields, and the caller's input. Programmatic edit reads a bounded
snapshot first and aborts on malformed, duplicate, missing, or over-cap data.
A dry-run without a snapshot emits a GET plus a derived full-array transform
plan, not a fabricated exact PATCH body. The GET/PATCH sequence has the
unavoidable concurrent-edit race of read-then-replace APIs; callers should
retry or reconcile when their workflow requires stronger coordination.

### Phase 15: Sprints

Status: complete.

Add board sprint list, sprint get, explicit issue sprint replacement, and
confirmed clear. Reuse board configuration precedence, support multiple sprint
IDs, and preserve the existing `update --sprint` behavior.

### Phase 16: Cross-resource hardening

Status: complete.

Audit command discovery, global preflight, output formats, stable errors,
redaction, public exports, documentation, and `mg` compatibility. Credential-
gated integration remains read-only by default; live mutations require an
explicitly designated queue and opt-in.

## Proposed module growth

```text
src/
  cli/
    context.ts
    errors.ts
    output.ts
  commands/
    search.ts
    create.ts
    update.ts
    transitions.ts
    status.ts
  config/
    project.ts
    resolve.ts
    schemas.ts
  tracker/
    client.ts
    pagination.ts
    request.ts
  issues/
    search.ts
    create.ts
    update.ts
    transitions.ts
```

Create these modules only when their responsibilities appear; do not perform a
speculative directory rewrite.

## Verification strategy

- Unit tests for schemas, parsers, TQL and request builders, output envelopes,
  configuration precedence, and pagination decisions.
- Mocked-fetch tests for HTTP requests, retries, errors, and cancellation.
- CLI tests through `runCli(args, context)` for arguments, output streams,
  exit codes, and valid JSON.
- Credential-gated integration tests remain read-only by default.
- Mutation tests require an explicitly designated Tracker queue.

For every phase:

```text
mg verify -r tracker-cli
```

When programmatic exports or behavior consumed by `mg` changes:

```text
mg verify -r tracker-cli -r mg
```

## Definition of done

A phase is complete when:

- configured checks pass;
- new behavior and compatibility constraints are tested;
- public functions are exported and documented where applicable;
- command handlers do not terminate the process directly;
- output and errors cannot reveal credentials;
- README examples match the implemented behavior;
- any affected workspace consumer is verified.
