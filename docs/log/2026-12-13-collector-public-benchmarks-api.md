# Work Log: Privacy-Hardened `GET /_/benchmarks/summary` Edge API (`#5628`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Task:** `docs/tasks/collector-public-benchmarks-api.md` (Wave 37, `#5628`)
- **Branch:** `antigravity/feat-5628-collector-benchmarks-api`

## Plan

1. Write `apps/collector/src/routes/benchmarks-summary.test.ts` and `apps/collector/src/routes/benchmarks-summary-privacy.test.ts` first against an in-memory `node:sqlite` D1 harness (`2026-12-08-initial.sql` + `2026-12-12-perf-runs.sql`).
2. Implement `apps/collector/src/routes/benchmarks-summary.ts` (`<= 600` LOC) with:
   - Strict `GET`/`HEAD` method check and closed `?window=7d|30d|90d` allowlist (rejecting differencing params with `400`).
   - Per-IP rate limiting (`RateLimiter(60, 1)` + `env.RL_TELEMETRY_IP` key `bench-summary:ip:<ipKey>`) before any D1/AE query.
   - Strict `k >= 5` anonymity on D1 `perf_runs`, `COUNT(DISTINCT session) >= 5 AND SUM(count) >= 100` on D1 `hists` (with SQL-side canonical vendor grouping so zero `session` IDs leave D1), and `windows >= 25 AND samples >= 500` on optional production `OBS_AE` with graceful D1 fallback.
   - Closed 9-value `CANONICAL_GPU_VENDORS` allowlist, rounded numeric outputs, `Cache-Control: public, max-age=300, stale-while-revalidate=60`, `X-Content-Type-Options: nosniff`, and `Cross-Origin-Resource-Policy: same-origin`.
3. Verify with `pnpm --filter @arcward/collector test`, `typecheck`, `lint`, and `pnpm check --strict --browser=none` (and full `pnpm check --strict` once ready).

## Status

- In progress.
