---
id: infra-admin-perf-command-center
title: "Unified /admin/perf Command Center UI, /admin/api/perf commit slicing, and /_/perf-run ingestion"
milestone: M4
wave: 34
package: apps/collector
owns:
  - apps/collector/src/routes/admin-perf.ts
  - apps/collector/src/routes/admin-perf.test.ts
  - apps/collector/src/routes/admin-api.ts
  - apps/collector/src/routes/admin-page.ts
  - apps/collector/src/routes/admin.ts
  - apps/collector/src/routes/perf-run.ts
  - apps/collector/src/routes/perf-run.test.ts
  - apps/collector/src/router.ts
  - apps/collector/src/lib/analytics-sql.ts
  - apps/collector/migrations/2026-12-12-perf-runs.sql
depends_on: [infra-hosting-static-headers]
critical_path: true
size: M
design: [08-performance-and-observability.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md, 45-cool-before-it-stutters.md]
---

## Goal

Unify real-user performance telemetry (`OBS_AE` + `OBS_DB`) and real-device `/bench/phone/` benchmark submissions into a single commit-correlated Performance Command Center at `/admin/perf` and `/admin/api/perf` (umbrella `#5421`, Wave C; Refs `#5376`). Surface Cold-Boot Waterfall timings, p50/p95/p99 FPS & long-frame rates, GPU pass timings, and quality-tier downshift rates sliced by `build` (commit SHA), device class, and GPU vendor — while keeping all admin views behind Cloudflare Access and all write ingestion strictly rate-limited and privacy-scrubbed.

## Consumes

- `apps/collector/src/routes/admin.ts` (`handleAdmin`, `adminIdentity`, `ADMIN_PREFIX`)
- `apps/collector/src/routes/admin-api.ts` (`API_PREFIX`, `parseQuery`, `handleAdminApi`, `BadRequest`)
- `apps/collector/src/routes/admin-page.ts` (`adminPage` — existing tab bar & DOM-safe rendering helpers; no unsafe `innerHTML`)
- `apps/collector/src/lib/analytics-sql.ts` (`hasAnalyticsEngineConfig`, `queryAnalyticsPerf`, `queryAnalyticsFrames`, `AnalyticsEngineConfig`)
- `apps/collector/src/lib/rate-limit.ts` (`checkDualRateLimit`, `clientIpRateKey`, `RateLimiter`)
- `apps/collector/src/lib/privacy.ts` (`scrubAddress`, `scrubFreeText`)
- `apps/collector/src/headers.ts` (`hasOptedOut`)
- `apps/web/src/bench/phone/summary.ts` (`PhoneReport` shape for `/_/perf-run` ingestion compatibility)

## Produces

- `apps/collector/migrations/2026-12-12-perf-runs.sql`:
  - `perf_runs` table storing sanitized `/bench/phone/` and synthetic benchmark run summaries (`id`, `received_at`, `build`, `source` (`'phone' | 'synthetic'`), `device_class`, `gpu_vendor`, `gpu_arch`, `scene_id`, `quality`, `fps_p50`, `frame_p50_ms`, `frame_p95_ms`, `frame_p99_ms`, `worst_ms`, `over20_ratio`, `cold_boot_ms`, `payload_json`) with indexes on `(received_at)` and `(build, received_at)`
- `apps/collector/src/routes/perf-run.ts` & `apps/collector/src/routes/perf-run.test.ts`:
  - `PERF_RUN_ENDPOINT = '/_/perf-run'`
  - `handlePerfRun(request: Request, env: Env): Promise<Response>` — accepts bounded JSON `POST` (`<= 64 KiB`), respects `hasOptedOut(request)` (returns `204` without storing when opted out), validates finite numeric fields & enums strictly, enforces `RL_TELEMETRY_ID` / `RL_TELEMETRY_IP` dual rate limits, scrubs address/GPU strings, and inserts into `perf_runs`
- `apps/collector/src/routes/admin-perf.ts` & `apps/collector/src/routes/admin-perf.test.ts`:
  - `buildPerfCommandCenterData(db: D1Database, env: Env, query: PerfCenterQuery): Promise<PerfCommandCenterResponse>` combining:
    - Commit-correlated Cold-Boot Waterfall quantiles (`boot.*` / `nav.*` events/hists)
    - p50 / p95 / p99 FPS, frame interval, and long-frame (`> 16.6 ms` / `> 50 ms`) shares sliced by `build`, `deviceClass`, and `gpuVendor`
    - Per-GPU-pass p50/p95 timings (`gpu.*` metrics compared against `FRAME_BUDGET_MS` / `GPU_PASS_BUDGETS_MS`)
    - Quality-tier downshift rates (`quality.downshift` / `pressure.*` counts/events)
    - Recent `/_/perf-run` device runs alongside RUM aggregates, flagging commits with `> 5%` p95 regression over the prior build
  - `renderAdminPerfPage(who: string, envName: Env['ENV']): string` — dedicated `/admin/perf` view (safe DOM construction, zero raw `innerHTML` injection of telemetry strings, links back to `/admin`)
- `apps/collector/src/lib/analytics-sql.ts`:
  - `queryAnalyticsPerfByBuild(...)` (ClickHouse SQL API query with `_sample_interval` weighting and strict SQL literal escaping, falling back cleanly to D1 when `CF_ACCOUNT_ID`/`AE_API_TOKEN` are unset or `db=preview`)
- `apps/collector/src/routes/admin.ts`, `admin-api.ts`, `admin-page.ts`, and `router.ts`:
  - Routes `GET /admin/perf` (Access-protected), `GET /admin/api/perf/center` (and enriched `/admin/api/perf` query parameters `groupBy=build|gpu|device`), and `POST /_/perf-run`
  - Links `/admin/perf` directly from the `/admin` Perf tab header

## Steps

1. Write unit tests first in `apps/collector/src/routes/perf-run.test.ts` and `apps/collector/src/routes/admin-perf.test.ts` covering:
   - `POST /_/perf-run`: valid phone payload -> `201` stored in `perf_runs`; `Sec-GPC: 1` or `arcward_telemetry=off` -> `204` with zero writes; oversized payload (`> 64 KiB`) -> `413`; NaN/negative/prototype-pollution keys -> `400`; rate-limit exceeded -> `429`.
   - `buildPerfCommandCenterData`: aggregates D1 `hists`/`events`/`counts`/`perf_runs` by `build`, `gpuVendor`, and `deviceClass`; detects `> 5%` commit regression cleanly; falls back cleanly to D1 when Analytics Engine secrets are absent or AE returns an error.
   - `GET /admin/perf` without valid Access JWT outside `ENV=dev` returns `404` with `X-Robots-Tag: noindex`.
2. Add `apps/collector/migrations/2026-12-12-perf-runs.sql` (strictly additive `CREATE TABLE IF NOT EXISTS` + indexes).
3. Implement `apps/collector/src/routes/perf-run.ts` and wire `PERF_RUN_ENDPOINT` into `apps/collector/src/router.ts`.
4. Extend `apps/collector/src/lib/analytics-sql.ts` with commit/GPU-grouped Analytics Engine queries (strictly reusing existing identifier/literal validation and bounded response streaming).
5. Implement `apps/collector/src/routes/admin-perf.ts` and wire `/admin/perf` in `apps/collector/src/routes/admin.ts`, `/admin/api/perf/center` (plus `groupBy` support) in `admin-api.ts`, and navigation link in `admin-page.ts`.
6. Run `pnpm --filter @arcward/collector test` and `pnpm check --strict`; verify `/admin/perf` locally via `pnpm dev` and on the Cloudflare preview URL.

## Definition of done

- `GET /admin/perf` and `GET /admin/api/perf/center` (and `/admin/api/perf`) return commit-correlated Cold-Boot Waterfall, FPS/long-frame percentiles, GPU pass timings, quality-tier downshift rates, and `/_/perf-run` records sliced by commit, device class, and GPU vendor.
- `POST /_/perf-run` enforces privacy opt-out (`Sec-GPC` / telemetry cookie), rate limits, size limits (`<= 64 KiB`), and input validation.
- Analytics Engine SQL API is queried in production with `_sample_interval` weighting and falls back gracefully to D1 in dev/preview or on missing secrets.
- `tools/check` (`no-innerhtml`, `security`, `layers`), `pnpm --filter @arcward/collector test`, and `pnpm check --strict` pass.
- Logged in `docs/log/YYYY-MM-DD-infra-admin-perf-command-center.md`.

## Out of scope

- Client-side `/bench/phone/` export/upload UI and local commit ledger CLI (`infra-bench-commit-ledger-and-phone-upload`).
- 1-click crash replay links in `/admin` (`infra-deterministic-crash-replay-link`, Wave 35).
- R2 sourcemap offload (`infra-r2-media-and-sourcemaps-offload`).
