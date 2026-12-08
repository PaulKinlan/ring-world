# 2026-12-08: fix #102 add epoch start time to obs loaf events (Antigravity, Gemini 4 Neon High)

- Updated `observePerformance()` in `packages/obs/src/browser-sources.ts` to include `start: Math.round(performance.timeOrigin + e.startTime)` (epoch ms) in the `loaf` `obs.event` payload so `pnpm logs slow` can use the exact frame window instead of estimating from event time.
- Added `packages/obs/src/browser-sources.test.ts` verifying that `long-animation-frame` entries emit `data.start === Math.round(performance.timeOrigin + startTime)` alongside `ms`, `blockingMs`, and scrubbed top `scripts`.
- Verification:
  - `pnpm test obs`: 10 test files, 48 tests passed (Node + Chromium; `obs.span` no-sink measured at `7.01 ns` vs `50 ns` budget).
  - `pnpm check`: passed (`repo checks passed: layers, imports, determinism, task files`; 18/18 affected Turbo tasks succeeded).
  - GitHub Actions `check` and `Workers Builds: arcward`: passed.
