---
id: logs-cli
title: "pnpm logs: read local telemetry"
milestone: M1
wave: 2
package: tools/logs
owns:
  - tools/logs/**
depends_on: [collector]
critical_path: false
size: S
design: [08-performance-and-observability.md]
---

## Goal

Let people and agents see what happened in a browser run without looking at the
screen (08), by reading the local D1 database the dev collector writes.

## Consumes

The local D1 SQLite file (find it the way Wrangler does, under `.wrangler/state/`; or
run `wrangler d1 execute --local`), the schema in `apps/collector/migrations/`.

## Produces

`pnpm logs errors|reports|events|slow|frames [--since 10m] [--json]` and
`pnpm logs --follow`, which appends new rows to `.logs/YYYY-MM-DD.jsonl` (git-ignored).
`slow` lists frames and long animation frames over budget with their spans.

## Steps

Tests against a fixture database; document in the package `AGENTS.md`.

## Definition of done

An agent can run the game headless (Playwright), then `pnpm logs errors --json` and get
the errors of that run.

## Out of scope

Production queries (Cloudflare dashboard and a later dashboard task).
