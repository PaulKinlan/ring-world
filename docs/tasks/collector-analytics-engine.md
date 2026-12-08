---
id: collector-analytics-engine
title: "Production Workers Analytics Engine SQL API in /admin/api (#183)"
milestone: M2
wave: 12
package: apps/collector
owns:
  - apps/collector/src/lib/analytics-sql.ts
  - apps/collector/src/lib/analytics-sql.test.ts
  - apps/collector/src/routes/admin-api.ts
  - apps/collector/src/routes/admin-page.ts
  - apps/collector/src/admin-worker.test.ts
  - apps/collector/src/env.ts
  - apps/collector/wrangler.jsonc
  - docs/ops/admin.md
  - apps/collector/AGENTS.md
depends_on: [admin-dashboard, collector, deploy-pipeline]
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Connect `/admin/api/perf`, `/admin/api/counts`, and `/admin/api/frames` on `db=prod` to
Cloudflare Workers Analytics Engine via its SQL API when production credentials are
configured, closing the gap noted in `docs/ops/admin.md` ("Production sends `hist` and
`count` records to Analytics Engine, not D1, so `perf`, `counts` and `frames` on
`db=prod` show only the overflow"). When credentials are absent, when querying `db=preview`,
or in local `ENV=dev`, endpoints must fall back cleanly to D1 without breaking existing
`/admin` UI tables or `pnpm logs --remote`.

## Consumes

- Ingestion schema already written to `env.OBS_AE` (`dataset: 'arcward_obs'`) in
  `apps/collector/src/routes/obs.ts` (`planBatch`, lines 82-122):
  - `hist` points (`blob1 = 'hist'`):
    - `blobs`: `['hist', r.n, r.th, ctx.build, gpuClass(ctx.gpu), ring]` (`blob1..blob6`)
    - `doubles`: `[r.p50, r.p95, r.p99, r.max, r.count]` (`double1..double5`)
    - `indexes`: `[analyticsIndex(r.n)]` (`index1`, hashed if > 96 UTF-8 bytes)
  - `count` points (`blob1 = 'count'`):
    - `blobs`: `['count', r.n, r.th, ctx.build, gpuClass(ctx.gpu), ring]` (`blob1..blob6`)
    - `doubles`: `[r.v]` (`double1`)
    - `indexes`: `[analyticsIndex(r.n)]`
  - Overflow records beyond `MAX_ANALYTICS_RECORDS` (`250` per invocation) in `obs.ts` still
    land in D1 `hists` and `counts` tables.
- Query parser, validation (`BadRequest`, `parseQuery`), paging (`page`), and D1 fallback
  queries (`perf`, `counts`, `frames`) in `apps/collector/src/routes/admin-api.ts`.
- Admin dashboard Perf tab (`admin-page.ts:206-220`) and `tools/logs/src/remote.ts`
  (`pnpm logs frames --remote`) response contracts.

## Produces

- `apps/collector/src/env.ts` & `apps/collector/wrangler.jsonc`:
  - Optional `Env` bindings/vars: `CF_ACCOUNT_ID?: string`, `AE_API_TOKEN?: string`
    (Worker secret set by Paul, never committed), and `AE_DATASET?: string` (default
    `'arcward_obs'` in `ENV=prod`; previews continue reading D1 `OBS_DB_PREVIEW`).
- `apps/collector/src/lib/analytics-sql.ts`:
  - Pure query builder and HTTP client for Cloudflare's Analytics Engine SQL API
    (`POST https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`
    with `Authorization: Bearer ${token}` and `FORMAT JSON`).
  - Safe SQL literal validation/escaping for `name` (exact or trailing `*` prefix),
    `thread`, `build`, `since`, `before`, `budget`, and `limit` (strictly disallowing raw
    user strings outside escaped string literals / validated finite numbers).
  - Weighted aggregation accounting for Analytics Engine's `_sample_interval` column:
    - `frames`: per `(blob3 AS thread, blob2 AS name)` returning `{ thread, name, windows: sum(_sample_interval), samples: sum(double5 * _sample_interval), p50: sum(double1 * double5 * _sample_interval) / greatest(sum(double5 * _sample_interval), 1), p95: max(double2), p99: max(double3), max: max(double4), overBudget: sum(if(double2 > budget, _sample_interval, 0)) }` ordered by `p95 DESC LIMIT <limit>`, matching `admin-api.ts:278-289`.
    - `perf`: histogram windows mapped cleanly to `{ thread, name, build, gpu, ring, t, count, p50, p95, p99, max }` ordered by `timestamp DESC LIMIT <limit>`.
    - `counts`: counter points mapped cleanly to `{ thread, name, build, gpu, ring, t, value }` ordered by `timestamp DESC LIMIT <limit>`.
- `apps/collector/src/routes/admin-api.ts` & `admin-page.ts`:
  - On `db === 'prod'`, `env.ENV === 'prod'`, and `env.CF_ACCOUNT_ID && env.AE_API_TOKEN`:
    `/admin/api/perf`, `/admin/api/counts`, and `/admin/api/frames` query Analytics Engine
    (with bounded request timeout and clean fallback or structured error telemetry; exact
    fallback policy when AE fails/times out keeps `/admin/api` responsive and logs via
    `console.error`). Adds optional `source: 'analytics-engine' | 'd1'` metadata while
    preserving all existing JSON fields expected by `admin-page.ts` and `tools/logs`.
  - Updates the `/admin` overview/perf UI note and `API_INDEX` descriptions when live
    Analytics Engine querying is active vs D1-only fallback.
- `docs/ops/admin.md`: documents `CF_ACCOUNT_ID` and `wrangler secret put AE_API_TOKEN`
  (Account Analytics Read permission only) setup.

## Steps

1. Write unit tests first in `apps/collector/src/lib/analytics-sql.test.ts` covering:
   - SQL generation for `/perf`, `/counts`, and `/frames`, `_sample_interval` weighting,
     `name` wildcard prefix escaping, injection/quote/NUL rejection, and `LIMIT` clamping.
   - HTTP query parsing (`FORMAT JSON` response mapping, non-200 handling, timeout abort).
2. Add `apps/collector/src/lib/analytics-sql.ts`, `env.ts` fields, and non-secret `wrangler.jsonc`
   defaults (`AE_DATASET`).
3. Update `admin-api.ts`, `admin-page.ts`, and `admin-worker.test.ts` (mocked `fetch` in
   Worker unit/integration tests proving `db=prod` uses AE when secrets exist, falls back
   to D1 when absent, and `db=preview` always stays on `OBS_DB_PREVIEW`).
4. Update `docs/ops/admin.md` and `apps/collector/AGENTS.md`; run
   `pnpm --filter @arcward/collector test` and `pnpm check`.

## Definition of done

- `apps/collector/src/lib/analytics-sql.test.ts` and `apps/collector/src/admin-worker.test.ts`
  cover query generation, SQL escaping, `_sample_interval` math, timeout/fallback, and
  `db=preview` D1 isolation.
- Existing `pnpm logs frames --remote` and `/admin` Perf tab contracts work with zero changes
  to `tools/logs`.
- No secrets or account tokens are committed to `wrangler.jsonc` or git.
- `pnpm check` passes across affected packages.
- No step for Paul. He has said Cloudflare is set up without token secrets (2026-12-08
  02:00 UTC), so nobody asks him to create or set `AE_API_TOKEN`. The Analytics Engine
  route ships dormant and `/admin/api/frames` keeps its existing fallback. Whether to add
  a read-only token later is an open question in `docs/questions/`, answered by Paul.

## Out of scope

- Changing `obs.ts` ingestion schema or `OBS_AE` blob/double layout (already live in prod).
- Migrating `events`, `spans`, `errors`, `reports`, or `sessions` out of D1.
- Modifying `tools/logs` CLI arguments or output formatting.
- Storing Cloudflare API tokens in GitHub or repo files.
