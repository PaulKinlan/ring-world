# 2026-12-09 — Feat: Pulse-Drive & Great-Ring Orbital Chord-Jump Trajectory Planner (`packages/sim/src/pulse-transit/`)

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/feat-sim-pulse-drive-chord-transit-planner`
- **Requests:** Paul Requests `#1`, `#13`, `#17`

## Changes

1. **`packages/sim/src/pulse-transit/types.ts` & `planner.ts`**
   - Built deterministic brachistochrone Pulse-Drive trajectory planner (`planPulseTransit`) handling triangle & trapezoidal accel/cruise/flip/braking curves across Small/Tuned/Great Ringworlds (`942,477,796,076 m` orbital secant chord shortcuts) and closed O'Neill cylinders (`0.85 * R` ceiling + `±0.42 * W` end-cap margin).
   - Added Option B land-strip landing guard (`enforceLandStripGuard`) snapping window-bay targets onto safe interior land bands (`even 6` & `odd 3` strips), spinward/antispinward Coriolis apparent-weight computation reusing `cylinderRimSpeedMps`, thermal capacitor load prediction, and zero-allocation `stepPulseTransitInto` (`0` edits to `packages/sim/src/index.ts` or `packages/core`).

2. **`packages/sim/src/pulse-transit/planner.test.ts`**
   - Verified triangle vs trapezoidal brachistochrone & Great-Ring orbital chord trajectories, Option B `bands: 6` & `3` glass-window landing guard, spinward vs antispinward Coriolis apparent gravity, full phase sequence (`accel -> cruise -> flip -> brake -> arrived`), vacuum + `reducedMotion` + `NaN` resilience, zero-alloc `out` reuse, and Rule-9 `measureBudget`.

## Verification & Measurements

- `pnpm exec biome check packages/sim/src/pulse-transit docs/log/2026-12-09-feat-sim-pulse-drive-chord-transit-planner.md` — passed (`Checked 3 files in 75ms. No fixes applied.`, 0 issues)
- `pnpm --filter @arcward/sim exec tsc --noEmit` — passed (0 errors)
- `pnpm --filter @arcward/sim exec vitest run --project node src/pulse-transit/` — passed (`1 passed (1)`, `3 passed (3)`; `[sim pulse-transit] 1000x stepPulseTransitInto: normalised=0.0457 ms (0.05 us/step, factor=6.00)`)
- `pnpm --filter @arcward/sim exec vitest run --project node` — passed (`63 passed | 1 skipped (64)` files, `504 passed | 1 skipped (505)` tests; 1 pre-existing skipped test in `src/water/capture.test.ts`; `[sim pulse-transit] 1000x stepPulseTransitInto: normalised=0.1855 ms (0.19 us/step, factor=1.00)`)
- `node tools/check/src/cli.ts` — passed (16/16 checks: `layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build` — passed (`1722 modules transformed`, built in `2.36s`)
