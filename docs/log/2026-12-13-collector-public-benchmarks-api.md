# Work Log: Privacy-Hardened `GET /_/benchmarks/summary` Edge API (`#5628`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Task:** `docs/tasks/collector-public-benchmarks-api.md` (Wave 37, `#5628`, Design 69 §3.4 & Design 32)
- **Branch:** `antigravity/feat-5628-collector-benchmarks-api`

## Summary of Changes

- **`apps/collector/src/routes/benchmarks-summary.ts`** (`586` LOC, `<= 600` LOC cap):
  - Exports `BENCHMARKS_SUMMARY_ENDPOINT`, `MIN_ANONYMITY_K` (`5`), `MIN_AE_WINDOWS` (`25`), `MIN_AE_SAMPLES` (`500`), `CANONICAL_GPU_VENDORS` (closed 9-vendor allowlist), `CanonicalGpuVendor`, `PublicBenchmarksSummaryResponse`, `BenchmarksSummaryOptions`, `canonicalizeGpuVendor`, and `handleBenchmarksSummary`.
  - **Method & Anti-Differencing Query Guard:** Accepts only `GET` and `HEAD` (`405` with `Allow: GET, HEAD` and `Cache-Control: no-store` otherwise). Accepts only `?window=7d|30d|90d` (default `30d`), rejecting unknown, duplicate, or differencing parameters (`since`, `before`, `build`, `session`, `gpu`, `deviceClass`, `address`) with `400` JSON (`Cache-Control: no-store`) before touching D1/AE.
  - **Per-IP Rate Limiting:** Consults `RateLimiter(60, 1)` + existing `env.RL_TELEMETRY_IP` binding (`bench-summary:ip:<ipKey>`) via `checkDualRateLimit` prior to any D1/AE query, returning `429` JSON with `Cache-Control: no-store` when denied (zero changes to `wrangler.jsonc`).
  - **Strict `k >= 5` Aggregation & Zero-PII SQL:**
    - D1 `perf_runs`: selects only coarse numeric/categorical fields (`gpu_vendor`, `device_class`, `quality`, `fps_p50`, `frame_p50_ms`, `frame_p95_ms`, `over20_ratio`, `cold_boot_ms`, bounded to `10,000` most recent rows via `ORDER BY received_at DESC`), canonicalizes vendor/device/quality, computes medians, and suppresses every bucket with `runs < 5` (incrementing `suppressedBuckets`).
    - D1 `hists` (dev/preview fallback when `OBS_AE` is unconfigured or fails): evaluates canonical GPU vendor grouping and `COUNT(DISTINCT session)` inside SQLite so zero raw `session` IDs leave D1 and single-session multi-GPU-string flooding cannot cross `k >= 5`; requires `distinct_sessions >= 5` AND `SUM(count) >= 100`.
    - Production `OBS_AE` (best-effort when `hasAnalyticsEngineConfig(env)`): groups strictly by `blob5` (`gpu`) alone (never `build` or `ring`), enforces `windows >= 25` AND `samples >= 500`, and falls back gracefully to D1-only on error, invalid dataset config, or timeout (`4 s`).
  - **Rounding & Edge Caching:** Rounds ms/fps to `1` decimal and `over20Ratio` to `3` decimals; emits `Cache-Control: public, max-age=300, stale-while-revalidate=60`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin` (and no `Vary` header so Cloudflare serves one shared 5-minute cache entry).
  - **Missing-Table Resilience:** Handles `no such table` gracefully without `500`.
- **`apps/collector/src/routes/benchmarks-summary.test.ts`**:
  - SQLite-backed D1 tests (`2026-12-08-initial.sql` + `2026-12-12-perf-runs.sql`) covering `canonicalizeGpuVendor`, `GET`/`HEAD`/`POST` (`405`), `7d`/`30d`/`90d` windows, exact medians & rounding, missing tables, `OBS_AE` merge + graceful D1 fallback, `Cache-Control` / security headers, and `429` per-IP rate limiting without touching D1 or AE.
- **`apps/collector/src/routes/benchmarks-summary-privacy.test.ts`**:
  - Red-team privacy suite verifying `1..4` row suppression vs `k = 5` emission, single/4-session `hists` flush-flood defense (`100` windows across `4` sessions + `< 100` samples across `5` sessions), crafted XSS/email/unique hardware string folding into `'other'` in both D1 and `OBS_AE`, differencing query parameter rejection (`400`), SQL column inspection, and recursive key/canary leak scanning.

## Verification

- Part-1 off-GPU check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) run on latest commit before requesting Part-1 audit and `[chromium-slot]` for final strict check.
