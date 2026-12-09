# 2026-12-09 — Fix sim/thermals degenerate ring reset, ts0/dtS overflow, finite column fields & NaN refresh (#1803)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1803
**Branch:** `antigravity/fix-1803-sim-thermals-guards`

## What changed
- `packages/sim/src/thermals/system.ts`:
  - Extracted `resetRuntimeState()` and validated finite positive `ring.widthM` alongside `circumferenceM` and `radiusM`, resetting any existing `ThermalRuntime` (`endGlide`, `hasSample = false`, `hasColumns = false`, `columns.length = 0`, `lastRing = null`) on degenerate ring dimensions instead of leaving stale active glider/sample state.
  - Flipped `maybeRefreshColumns()` distance comparison to `!(ds * ds + du * du <= threshold * threshold)` so non-finite deltas trigger refresh.
- `packages/sim/src/thermals/field.ts`:
  - Wrapped `pos.ts0` modulo `C / TILE_BASE_M` ahead of `TILE_BASE_M` multiplication in `evaluateThermalField()` so extreme `pos.ts0` (`1e308`) cannot overflow `absSM` to `NaN`.
  - Required `Number.isFinite(...)` on `col.radiusM`, `col.heightM`, `col.peakLiftMps`, and `col.conditionScale`, and flipped `distSq >= maxR2` to `!(distSq < maxR2)` so `Infinity` column fields cannot produce `Infinity`/`NaN` lift.
- `packages/sim/src/thermals/wasm/index.ts`:
  - Required `Number.isFinite(...)` on `col.radiusM`, `col.heightM`, `col.peakLiftMps`, and `col.conditionScale` in `packColumnsRange()` and sanitized Wasm `outLifts` accumulators against non-finite outputs.
- `packages/sim/src/thermals/glide.ts`:
  - Guarded `state.pos.{s,u,h} + state.vel{S,U,H} * dtS` finiteness ahead of `wrapPos(toScratch, C)` so extreme `dtS` (`1e308`) never turns glider position into `NaN`.
  - Guarded `Number.isFinite(rotScratch.aH)` before computing `state.effectiveG` in both inactive and touchdown branches.
- `packages/sim/src/thermals/thermals.test.ts`:
  - Added regression coverage for degenerate ring-switch teardown, extreme `ts0` + `Infinity` column handling, and huge `dtS` glider step finiteness (`#1803`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/sim lint`: PASS (`biome check .`, `191` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/thermals/`: PASS (`2/2` files, `16/16` tests; `steady-state evaluateThermalField + stepThermalGlide = 2.57 us/tick` vs `50 us` budget; WASM `113-col = 2.51 us` vs TS `5.72 us`)
