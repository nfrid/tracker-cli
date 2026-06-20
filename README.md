# tracker-cli

A Bun-powered TypeScript CLI for extracting and refining Yandex Tracker ticket data.

## Requirements

- [Bun](https://bun.sh/) 1.3+

## Install

```bash
bun install
```

## Run

```bash
bun run start -- --help
```

Or directly:

```bash
bun run src/index.ts --help
```

## Scripts

- `bun run typecheck` — TypeScript validation
- `bun run lint` — Biome linting
- `bun run format` — Biome formatting check
- `bun run check` — full validation
- `bun run check:fix` — apply safe Biome fixes
