# @arcward/tool-logs

`pnpm logs`: read local telemetry from the dev collector database.

- **Layer:** 8. May depend only on packages of a lower layer: none.
- **Tasks:** `logs-cli`, `admin-dashboard` (`--remote`) (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Use it

```
pnpm -s logs errors --since 10m --json     # the errors of a run, as one JSON array
pnpm logs reports [--type crash]           # browser reports: crash, deprecation, ...
pnpm logs events [--name loaf | --name frame.*]
pnpm logs slow [--budget 16.6]             # frames and long animation frames over budget, with their spans
pnpm logs frames                           # timing histograms per thread and name
pnpm logs phone-report [run-id] [--remote] # a /bench/phone/ report as a table for a PR
pnpm logs --follow [command]               # append new rows to .logs/YYYY-MM-DD.jsonl
pnpm logs --help
pnpm -s logs errors --remote --since 1h --json   # production, through the admin API
pnpm logs slow --remote --preview                # preview data, through the admin API
```

`--remote` reads `https://arcward.app/admin/api` (or `--url`, or `$ARCWARD_ADMIN_URL`)
with a Cloudflare Access service token from `ARCWARD_ACCESS_CLIENT_ID` and
`ARCWARD_ACCESS_CLIENT_SECRET` (`docs/ops/admin.md`). The commands and `--json` output
are the same as local; `--follow` and `--db` are local only.

Every command takes `--since 30s|10m|2h|1d|<ISO time>`, `--session <id>`, `--limit n`
(default 50), `--json` and `--db <file>`. Use `pnpm -s` with `--json`: without it pnpm
prints its own banner lines on stdout first. Exit code 2 means bad arguments or no
database (the message says how to make one).

**The agent loop (definition of done of `logs-cli`):** start the game or the collector
(`pnpm dev`, or `pnpm --filter @arcward/collector dev:fixture`), drive it headless with
Playwright, then `pnpm -s logs errors --since 5m --json` lists that run's errors. Add
`--session <id>` to narrow to one page visit (the obs context's `session`).

### Where the data comes from

- The local D1 database: one SQLite file under
  `<apps/web | apps/collector | root>/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/`.
  The newest file there that has the telemetry tables is used; `--db` or
  `ARCWARD_LOGS_DB` picks one. It is opened read-only, so it can be read while the dev
  server writes to it.
- The schema is `apps/collector/migrations/`. Tests build their fixture database from
  those same files, so a schema change that breaks a query fails here.
- `--since` compares the collector's receive time (`received_at`, and `last_seen` for
  errors, which are grouped by fingerprint and counted).

### What `slow` means

- A **frame** is a span named `frame` or `frame.<name>` (one dot) longer than the
  budget. Spans are sampled (1 frame in 60 by default), so only sampled frames show.
- A **long animation frame** is an obs `loaf` event (from `PerformanceObserver`) longer
  than the budget. Its event has no start time yet, so its window is estimated as
  `t - ms`, its spans are matched in `[t - ms - 100, t]`, and it is marked `approx` /
  "window estimated" (`ms` stays the measured duration). When obs adds a `start` (epoch
  ms) to the event data (issue #102), it is used instead.
- **Their spans** are the spans of the same session, on any thread, that overlap the
  frame's window, longest first (at most 12).
- Histogram windows named `frame` or `frame.*` whose p95 is over budget are listed after.
- The default budget is one 60 Hz frame, 16.6 ms (`FRAME_BUDGET_MS.total` in
  `@arcward/core`; copied, because this tool depends on no package).

### `--follow`

Reads every `--interval` ms (default 1000) and appends each new row as one JSON line,
`{"table": "errors" | "reports" | "events" | "spans" | "hists" | "counts", ...columns}`,
to `.logs/YYYY-MM-DD.jsonl` (UTC date, git-ignored). It starts from now, or from
`--since`. It prints errors, reports and events as they arrive (`--json`: every row).
An error that repeats is written again with its new count. With a command it follows
only that command's tables.

Append-only tables are read by SQLite `rowid` (insertion order), not by time: the
collector stamps `received_at` before its write commits, so a slow request can commit
an older time after a newer one, and a time cursor would skip it. Errors are upserted,
so they are re-read 60 s behind the newest `last_seen` and deduplicated by id and count.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test tool-logs
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
