# 2026-12-09 — `fix(ui/perf-hud)`: vsync-aware 60 Hz thresholds for `frame interval` row (`Closes #1155`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Issue:** `Closes #1155`

## Root cause

`FRAME_BUDGET_MS.total` is `16.6 ms`, whereas a locked 60 Hz display's vsync interval is `16.6667 ms` (with normal `rAF` jitter yielding `p95 = 16.7–17.8 ms`). Calling `budgetStatus(p95, budget)` (`frac > 1.0 -> 'over'`) on `FRAME_INTERVAL_METRIC` flagged every locked-60 fps session as red `✕ OVER`, contradicting the 100%-green sparkline directly above it (which already uses `FRAME_BUDGET_MS.total * 1.1 = 18.26 ms` as its green threshold).

## Fix

- Added `frameIntervalStatus(p95, budget)` (`<= 1.1×` ok, `<= 1.5×` warn, `> 1.5×` over) and `metricBudgetStatus(metricName, p95, budget)` in `packages/ui/src/panels/perf-hud/metrics.ts`, preserving strict `budgetStatus(p95, budget)` (`0.8× / 1.0×`) for all CPU and GPU work-time bars.
- Computed `BarRow.status` in `groupMetrics(...)` and used `metricBudgetStatus(...)` in `buildPerfSnapshot(...)` so both the HUD badge and exported JSON snapshot stay consistent.
- Updated `syncBars(...)` in `packages/ui/src/panels/perf-hud/panel.ts` to read `r.status`.
- Added unit tests in `packages/ui/src/panels/perf-hud/metrics.test.ts` and Chromium DOM/ARIA tests in `packages/ui/src/panels/perf-hud/panel.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint`: PASS
- `@arcward/ui` Node (`src/panels/perf-hud/metrics.test.ts`, `quality.test.ts`): PASS
- `@arcward/ui` Chromium (`src/panels/perf-hud/panel.browser.test.ts`): PASS
