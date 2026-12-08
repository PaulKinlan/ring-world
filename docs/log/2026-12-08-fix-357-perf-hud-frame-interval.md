# Fix #357: Label perf-hud `render.interval` row as `frame interval`

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #357 (`found`, `size-S`)
- **Branch:** `antigravity/fix-357-perf-hud-frame-interval`
- **Contracts changed:** None (reuses `FRAME_INTERVAL_METRIC` from `@arcward/core` PR #353).

## Changes
- `packages/ui/src/panels/perf-hud/metrics.ts`: extracted `threadLabel(e)` so `FRAME_INTERVAL_METRIC` (`render.interval`) is labelled `'frame interval'` instead of colliding with `render.frame`'s `'render'` thread label (`UI_UPDATE_METRIC` remains `'ui'`).
- `packages/ui/src/panels/perf-hud/metrics.test.ts`: verified `'frame interval'` uses `FRAME_BUDGET_MS.total`, stays distinct from `'render'`, and is ignored when emitted from the wrong thread.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/ui typecheck` & `lint`: PASS
- `pnpm --filter @arcward/ui exec vitest run src/panels/perf-hud/metrics.test.ts`: PASS
- Full affected CI suite verified on GitHub Actions `check`.
