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
bun run src/index.ts --help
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

## Scripts

- `bun run typecheck` — TypeScript validation
- `bun run lint` — Biome linting
- `bun run format` — Biome formatting check
- `bun run check` — full validation
- `bun run check:fix` — apply safe Biome fixes
