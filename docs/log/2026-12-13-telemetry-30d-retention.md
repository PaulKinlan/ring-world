# 2026-12-13 — telemetry 30-day retention (#5917)

Issue #5917: the draft privacy page (#5899, PR #5915) and design 32 ("Retention") say raw
telemetry is kept for 30 days, but nothing deleted it.

## What I found

- Six raw telemetry tables in the obs D1 database (`migrations/2026-12-08-initial.sql`):
  `reports`, `events`, `spans`, `hists` and `counts` carry `received_at` (milliseconds,
  `Date.now()` at ingest, indexed). `errors` holds one row per fingerprint with `last_seen`
  (milliseconds, indexed).
- `wrangler.jsonc` binds no R2 bucket, so there is no raw telemetry in R2 to purge.
- Previews get no cron schedule (`wrangler.jsonc`), so the preview database would never be purged
  by its own worker. Production binds it as `OBS_DB_PREVIEW` (for the admin dashboard), so the
  production cron can purge it too.
- `perf_runs` (device and synthetic benchmark summaries, #5448) also has `received_at`, but it is
  not in the issue's list and feeds commit-correlated dashboards. I left it alone and noted it on
  the PR as an open question rather than deleting benchmark history unasked.

## What changed

- `apps/collector/src/lib/telemetry-retention.ts` (new): `purgeRawTelemetry(db, nowMs)` deletes
  rows whose timestamp is strictly older than `nowMs - 30 days` from a fixed table list, using
  `DELETE ... WHERE rowid IN (SELECT rowid ... WHERE <col> < ? LIMIT ?)` in batches of 5,000 rows,
  at most 20 statements per table per run. A table that hits the cap is reported as `truncated`
  and finishes on the next run. Each table runs independently; a failure is reported in `failed`
  and the others still run. `errors` is aged by `last_seen`, so a group that keeps occurring stays.
- `apps/collector/src/worker.ts`: the existing hourly cron (`0 * * * *`) now also purges
  `OBS_DB` and, when bound and distinct, `OBS_DB_PREVIEW`, logging one
  `{"arcward":"telemetry-retention", ...}` line per database. The 5-minute push cron is unchanged.

Hourly rather than a new daily cron: it needs no `wrangler.jsonc` change, an hourly indexed range
query that finds nothing costs one cheap statement per table, and the bounded batches drain any
backlog across runs instead of in one long write. The retention promise (at most 30 days) holds
either way, with rows removed within an hour of turning 30 days old.

## Tests

`apps/collector/src/lib/telemetry-retention.test.ts` (real SQLite via `node:sqlite`, real
migrations), 5 tests, all passing:

- all six tables: rows 90 days old and 1 ms past 30 days are deleted; rows exactly 30 days old,
  29 days old and new are kept;
- `errors` is aged by `last_seen`: a recurring group first seen 120 days ago is kept;
- bounded batches: 10 expired rows with batch 3 and cap 2 delete 6, report `truncated`, and the
  next run deletes the remaining 4; an empty table costs one statement per run;
- a missing table is reported in `failed` and the other tables are still purged;
- `worker.scheduled`: the hourly cron purges both the obs and preview databases; the push cron
  touches neither.
