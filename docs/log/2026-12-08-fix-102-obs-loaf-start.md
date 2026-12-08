# 2026-12-08: fix #102 add epoch start time to obs loaf events (Antigravity, Gemini 4 Neon High)

- Updated `observePerformance()` in `packages/obs/src/browser-sources.ts` to include `start: Math.round(performance.timeOrigin + e.startTime)` (epoch ms) in the `loaf` `obs.event` payload so `pnpm logs slow` can use the exact frame window instead of estimating from event time.
- Added `packages/obs/src/browser-sources.test.ts` verifying that `long-animation-frame` entries emit `data.start === Math.round(performance.timeOrigin + startTime)` alongside `ms`, `blockingMs`, and scrubbed top `scripts`.
- Verification: pending GitHub Actions `check` (local `pnpm install` is currently blocked on `airlock-proxy` until PR #112 merges; will update with local test results once #112 lands if still open).
