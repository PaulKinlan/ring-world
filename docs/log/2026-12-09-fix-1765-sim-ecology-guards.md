# 2026-12-09 — Fix #1765: `sim/ecology` flag-disable reset, degenerate RingSpec/clock guards & sparse `coordsScratch` hygiene

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** #1765
- **Branch:** `antigravity/fix-1765-sim-ecology-guards`

## What changed

1. **`packages/sim/src/ecology/state.ts`**
   - Reset `EcologyRuntime` via `resetGridState()` inside `stepEcologySim()` when `?flags=ecology` is disabled (staying O(1) zero-allocation on dormant worlds via `runtimes.get(world)`), preventing stale `EcologyGrid`, `TreeOfLife`, `lastClockS`, and queued impulse leaks across flag toggles.
   - Guarded `ensureGrid()` against non-finite/non-positive `ring.circumferenceM` and `ring.widthM` so `sharedRingContext(ring)` never throws `RangeError` on degenerate ring specs.
   - Hardened `resolveNormS()` and `resolveNormU()` to check finite positive `circumferenceM` / `halfW` before `floorMod` / division, and clamped `col`/`row` lower bounds to `>= 0` in `populateLocalSample()`.
   - Zeroed `coords[i * 2]` and `coords[i * 2 + 1]` on missing/sparse `positions[i]` entries in `sampleLocalEcologyBatch()` so reused `coordsScratch` buffers cannot leak prior-frame coordinates.
   - Guarded `grid.stepGameS > 0 && Number.isFinite(grid.stepGameS)` and capped `rt.lastClockS = Math.min(nowS, ...)` in `stepEcologySim()`.
2. **`packages/sim/src/ecology/ecology.test.ts`**
   - Added regression tests covering flag-disable reset, sparse `coordsScratch` zeroing, and degenerate `RingSpec` handling (`#1765`).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS.
- `@arcward/sim` Node `src/ecology/ecology.test.ts`: **1/1 file, 8/8 tests PASS** (`11.6 us/tick` vs `250 us` budget).
