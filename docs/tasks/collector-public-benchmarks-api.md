---
id: collector-public-benchmarks-api
title: "Privacy-hardened GET /_/benchmarks/summary edge API with strict k>=5 anonymity, caching, and rate limiting"
milestone: M4
wave: 37
package: apps/collector
owns:
  - apps/collector/src/routes/benchmarks-summary.ts
  - apps/collector/src/routes/benchmarks-summary.test.ts
  - apps/collector/src/routes/benchmarks-summary-privacy.test.ts
depends_on: []
critical_path: false
size: M
design: [69-public-changelog-and-benchmarks.md, 32-telemetry-privacy.md, 40-security-and-agent-threat-model.md, 08-performance-and-observability.md]
---

## Goal

Implement the read-only public endpoint `GET /_/benchmarks/summary` in `apps/collector/src/routes/benchmarks-summary.ts` returning strictly anonymous, k-anonymized (`k >= 5`) community GPU-tier performance summaries from D1 (`perf_runs` and dev/preview `hists`) and optional production Analytics Engine (`OBS_AE`), with zero session IDs, zero IP/UA, zero `payload_json`/world addresses/error text, `Cache-Control: public, max-age=300`, and per-IP rate limiting (tracked in `#5628`, decision `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`).

> **Hold note:** Held per Paul's instruction (`2026-12-13`) pending explicit go-ahead before claiming or dispatching workers.

## Consumes

- `apps/collector/src/env.ts` (`Env`: `OBS_DB`, `ENV`, `CF_ACCOUNT_ID`, `AE_API_TOKEN`, `AE_DATASET`, `RL_TELEMETRY_IP`)
- `apps/collector/migrations/2026-12-12-perf-runs.sql` (`perf_runs` table: `received_at`, `device_class`, `gpu_vendor`, `quality`, `fps_p50`, `frame_p50_ms`, `frame_p95_ms`, `over20_ratio`, `cold_boot_ms`)
- `apps/collector/migrations/2026-12-08-initial.sql` (`hists` table for dev/preview fallback: `received_at`, `session`, `name`, `count`, `p50`, `p95`, `gpu`)
- `apps/collector/src/lib/analytics-sql.ts` (`hasAnalyticsEngineConfig`, `queryAnalyticsPerfByBuild` or coarse GPU aggregate query helper)
- `apps/collector/src/lib/body.ts` (`json`, `methodNotAllowed`, `parseRequestUrl`)
- `apps/collector/src/lib/rate-limit.ts` (`checkDualRateLimit` / `clientIpRateKey`, `RateLimiter`, `tokenBucketQuota`)
- `apps/collector/src/routes/shared-directory.ts` (reference pattern for safe missing-table `safeAll` and public read-only JSON responses)

## Produces

- `apps/collector/src/routes/benchmarks-summary.ts` (`<= 600` LOC):
  - Exports:
    - `BENCHMARKS_SUMMARY_ENDPOINT = '/_/benchmarks/summary'`
    - `MIN_ANONYMITY_K = 5`
    - `MIN_AE_WINDOWS = 25` and `MIN_AE_SAMPLES = 500`
    - `CANONICAL_GPU_VENDORS = ['apple', 'nvidia', 'amd', 'intel', 'qualcomm', 'arm', 'google', 'mesa', 'other'] as const`
    - `canonicalizeGpuVendor(raw: unknown): CanonicalGpuVendor`
    - `PublicBenchmarksSummaryResponse` interface (`v: 1`)
    - `handleBenchmarksSummary(request: Request, env: Env, opts?: BenchmarksSummaryOptions): Promise<Response>`
  - Method & Query Validation:
    - Accepts ONLY `GET` and `HEAD` (`405` with `Allow: GET, HEAD` otherwise).
    - Accepts ONLY `?window=7d|30d|90d` (default `30d`). Rejects unknown or differencing query parameters (`since`, `before`, `build`, `session`, `gpu`, `deviceClass`, `address`) with `400` JSON to prevent sliding-window differencing attacks.
  - Rate Limiting (reusing existing `env.RL_TELEMETRY_IP` binding so `wrangler.jsonc` `ratelimits` array is untouched):
    - Applies per-IP rate limiting (`RateLimiter(60, 1)` + `env.RL_TELEMETRY_IP` key `bench-summary:ip:<ipKey>`) before touching D1 or Analytics Engine on cache miss; returns `429` JSON with `Cache-Control: no-store` when denied.
  - Strict Privacy & `k >= 5` Aggregation:
    - D1 `perf_runs`: selects ONLY coarse aggregate fields (`gpu_vendor`, `device_class`, `quality`, `fps_p50`, `frame_p50_ms`, `frame_p95_ms`, `over20_ratio`, `cold_boot_ms`) within `[now - windowDays, now]` — **NEVER** selects `id`, `payload_json`, `scene_id`, `gpu_arch`, `build`, or per-row `received_at`. Canonicalizes `gpu_vendor` into `CANONICAL_GPU_VENDORS` and drops every `(gpuVendor, deviceClass, quality)` group with `runs < 5`, incrementing `suppressedBuckets` only.
    - D1 `hists` (dev/preview fallback when `OBS_AE` not configured): groups by canonical `gpuVendor` for `name IN ('render.interval', 'render.frame')`, strictly requiring `COUNT(DISTINCT session) >= 5` AND `SUM(count) >= 100`.
    - Production `OBS_AE` (best-effort when `hasAnalyticsEngineConfig(env)`): aggregates strictly by canonical `gpuVendor` alone (never `build × gpu`), dropping any vendor with `windows < 25` OR `samples < 500`, falling back gracefully to D1-only if `OBS_AE` times out or fails.
    - Rounds numeric outputs (`1` decimal for ms/fps, `3` decimals for `over20Ratio`) and returns strictly allowlisted keys (`v`, `generatedAt`, `windowDays`, `minK`, `source`, `communityTiers`, `rumGpuTiers`, `suppressedBuckets`).
    - Sets `Cache-Control: public, max-age=300, stale-while-revalidate=60` (`no-store` on errors/429), `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`.
- `apps/collector/src/routes/benchmarks-summary.test.ts`:
  - Unit & SQLite-backed D1 tests covering `GET`/`HEAD`/`POST` (`405`), `7d`/`30d`/`90d` windows, missing-table resilience (`no such table`), Analytics Engine merge + fallback on AE failure, exact percentile/rounding outputs, `Cache-Control: public, max-age=300`, and `429` rate-limit enforcement without touching D1.
- `apps/collector/src/routes/benchmarks-summary-privacy.test.ts`:
  - Dedicated privacy & red-team suite proving:
    - Buckets with `1`, `2`, `3`, or `4` `perf_runs` rows are NEVER emitted (`communityTiers` omits them; only `suppressedBuckets` increments), and a bucket appears only at `>= 5`.
    - In `hists`, `100` windows from `1..4` distinct `session` IDs are NEVER emitted (defeats single-device flush flooding); `5` distinct sessions with `>= 100` samples ARE emitted.
    - Crafted/XSS/PII `gpu_vendor` strings (e.g., emails, `<script>`, unique hardware strings) fold cleanly into `'other'` and never appear verbatim in the response.
    - Differencing query params (`?since=...`, `?build=...`, `?session=...`, `?gpu=...`) return `400`.
    - Deep recursive key/value scan of response JSON asserts zero occurrences of `id`, `session`, `ip`, `userAgent`, `user_agent`, `address`, `ring`, `payload_json`, `error`, `stack`, or seeded canary emails/addresses/session IDs.

## Steps

1. Write `benchmarks-summary.test.ts` and `benchmarks-summary-privacy.test.ts` first against an in-memory `node:sqlite` D1 harness (matching `rate-limit-coverage.test.ts` using `2026-12-08-initial.sql` and `2026-12-12-perf-runs.sql`).
2. Implement `apps/collector/src/routes/benchmarks-summary.ts` cleanly within `<= 600` LOC.
3. Run `pnpm --filter @arcward/collector test`, `pnpm --filter @arcward/collector typecheck`, `pnpm --filter @arcward/collector lint`, and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- All unit and privacy/red-team tests in `benchmarks-summary.test.ts` and `benchmarks-summary-privacy.test.ts` pass.
- Strictly zero rows or buckets below `k = 5` (or `windows < 25` / `samples < 500` on `OBS_AE`) can ever be emitted.
- Zero PII/session/IP/UA/address/`payload_json` fields are ever selected from D1 or serialized to JSON.
- Per-IP rate limiting denies with `429` before D1/AE queries execute, without altering `wrangler.jsonc`.
- `apps/collector/src/routes/benchmarks-summary.ts` stays `<= 600` LOC; `pnpm check --strict` passes; work logged in `docs/log/YYYY-MM-DD-collector-public-benchmarks-api.md`.

## Out of scope

- Wiring `handleBenchmarksSummary` into `apps/collector/src/router.ts`, `headers.ts`, or `wrangler.jsonc` (owned by `#5630` `collector-public-pages-routing`).
- Adding new `ratelimits` bindings to `wrangler.jsonc` (reuses `RL_TELEMETRY_IP` with distinct prefix).
- Changing `POST /_/perf-run`, `/admin/perf`, or `@arcward/core`.
