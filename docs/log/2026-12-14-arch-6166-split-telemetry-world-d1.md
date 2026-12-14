# 2026-12-14 — `#6166` (`arch-6166-split-telemetry-world-d1`)

- **Issue:** `#6166` (`cost: raw telemetry shares the arcward_obs D1 database with shared-world data; 10 GB cap is reached at ~20x traffic`)
- **Identity:** `[antigravity m4-mcp-key]`

## Root Cause & Architecture

1. While shared-world ops (`/w/`, `echo-stones`, `signal-fires`, `player-reports`, `shared-traces`, `day-atlas`, `ring-repairs`, `mcp`) already consulted `env.WORLD_DB ?? env.OBS_DB`, raw telemetry routes (`/obs`, `/reports`, `/perf-run`, `/dev/recent`, `/admin/api/*`, `/admin/api/perf*`), push notification tables (`push_subscriptions`, `push_schedule`), and email routing (`email_routes`, `email_log`) all targeted `env.OBS_DB` directly, leaving no binding path for a dedicated `TELEMETRY_DB` (`arcward_telemetry`) and leaving `push_*` / `email_*` coupled to `OBS_DB`.
2. Raw `spans` retention was set to 30 days alongside low-volume tables, even though frame/pass aggregates are written to Analytics Engine (`OBS_AE`) and `spans` accounts for the bulk of D1 growth.
3. Hourly `purgeRawTelemetry()` capped every table at `20 * 5,000 = 100k` rows/hour, falling behind at 100x traffic (`~130k spans/hr`).
4. `/admin/api/summary` did not inspect D1 byte size or warn when approaching half of D1's `10 GiB` limit (`5 GiB`).

## Changes

- `apps/collector/src/env.ts` & `apps/collector/src/lib/d1.ts`: Added optional `TELEMETRY_DB` / `TELEMETRY_DB_PREVIEW` bindings and centralized `worldDb(env)`, `telemetryDb(env)`, `telemetryPreviewDb(env)`, and `isTelemetrySplit(env)` helpers — preserving `OBS_DB` single-DB fallback when neither `TELEMETRY_DB` nor `WORLD_DB` is bound.
- Telemetry routing (`telemetryDb` / `telemetryPreviewDb`): `apps/collector/src/routes/{obs.ts,reports.ts,dev-recent.ts,perf-run.ts,benchmarks-summary.ts,admin-perf.ts,admin-api.ts}` and hourly telemetry retention in `apps/collector/src/worker.ts`.
- World/push/email routing (`worldDb`): `apps/collector/src/push/{route.ts,sender.ts}`, `apps/collector/src/routes/admin-email.ts`, inbound email + cron moderation/signal-fire purge in `apps/collector/src/worker.ts`.
- `apps/collector/src/routes/health.ts`: `?db=1` checks `telemetryDb(env)` and also `worldDb(env)` when split.
- `apps/collector/src/lib/telemetry-retention.ts` & `docs/design/32-telemetry-privacy.md`: Shortened `spans` retention to **7 days** (`SPAN_RETENTION_MS`) and raised `spans` purge budget to `SPAN_PURGE_MAX_BATCHES = 60` (`300k` rows/hour, `>2x` the `~130k/hr` 100x ingest rate) while keeping `reports`, `events`, `hists`, `counts`, and `errors` at **30 days**.
- `apps/collector/src/lib/d1-storage.ts` & `apps/collector/src/routes/admin-api.ts`: Added `storage` reporting (`split`, `warnBytes: 5 GiB`, `maxBytes: 10 GiB`, per-DB byte size via `pragma_page_count()`/`pragma_page_size()` with graceful `null` fallback on mocks, and `warnings` when `>= 5 GiB`) to `/admin/api/summary`.
- `apps/collector/migrations-telemetry/2026-12-14-telemetry-initial.sql` & `docs/ops/d1-split.md`: Standalone telemetry-only schema and 2-step Cloudflare D1 cutover runbook.
- `apps/collector/src/lib/d1-split.test.ts` & `apps/collector/src/lib/telemetry-retention.test.ts`: Added unit tests verifying zero cross-writes under both `TELEMETRY_DB` and `WORLD_DB` splits, single-DB fallback, 7d `spans` retention, and `>= 5 GiB` storage warnings.

## Checks

- Stage 1 (`--browser=none`): running on exact head (`0` Chromium launched).
