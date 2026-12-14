# 2026-12-14 — `perf(worldgen)`: accelerate `ground.sweepCapsule` and `sampleSurface` probes (`#6126`)

- **Issue:** Closes #6126 (see #5376, complements #6088)
- **Branch:** `antigravity/perf-6126-ground-sweep-capsule`
- **Scope:** Strictly `packages/worldgen/src/terrain/ground.ts`, `packages/worldgen/src/terrain/ground-surface.ts`, `packages/worldgen/src/terrain/ground-sweep-cache.ts`, `packages/worldgen/src/terrain/ground-sweep-cache.test.ts`, and this log file (zero `packages/core` or `pnpm-lock.yaml` changes).

## Summary of Changes

1. **Padded `CarveSet` reuse & 0-ULP empty fine-region fast path (`packages/worldgen/src/terrain/ground-sweep-cache.ts`, `539` LOC):**
   - Expanded `createSweepProbeCache` open-addressed ring buffer from `128` to `512` slots (`PROBE_CACHE_MASK = 511`) while preserving `-0`/`+0` (`Object.is`) and `NaN` isolation plus O(1) `sweepGen` generation invalidation.
   - Added allocation-free `computeRimBoundsInto` writing rim `(s, u)` bounds into a caller-reused struct.
   - Upgraded `createRingSweepSampler(ctx)` on fine-lattice rings (`useFine = needsFineLattice(ctx)`): caches a padded `CarveSet` (`REGION_PAD_HALF_M = 48`, `REGION_PAD_EXTRA_M = 8`, bounded by `MAX_GATHER_SPAN_M = 256`) across consecutive walks on the same `Ground` instance while isolating state strictly per sampler instance (no cross-ring leaks). Legacy non-fine rings keep exact tight box bounds.
   - Added O(1) 0-ULP-exact `isFineRegionEmptyExact(...)` + `boxIntersectsGullyBand(...)` (using monotone `vnoise1` meander bounds, `gullyDir`, CSR `bucketStart`, and `lakeIndex`) to skip `carveInSet` when no valley, stream, gully, or lake intersects the padded sweep box (falling back across `s = 0 / C` seams).

2. **`sampleSurface` extraction & smart probe gating (`packages/worldgen/src/terrain/ground-surface.ts`, `423` LOC):**
   - Extracted `SurfaceSample`, `sampleSurface`, `considerHemispherePoint`, `evalRadialClearance`, `evalHintClearance`, and `refineUphillContact` out of `ground.ts` into a dedicated `ground-surface.ts` helper module (`<= 600` LOC ratchet).
   - Added fast center-only exit when `radiusM <= 0 && cH > g` before probing the 4 cardinals (`5 -> 1` call).
   - Added `skipAirRefinement` early-out on airborne march steps (`out.clearance > AIR_SKIP_MARGIN_M + 2 * maxCurv`, `AIR_SKIP_MARGIN_M = 0.25`) while keeping full contact refinement everywhere near terrain.
   - Reused `zFwdMid` and `zFwdOuter` cardinal probe hints inside `refineUphillContact(fwd)` and gated `refineUphillContact(fwd)` on `fwdMinClr <= out.clearance + Math.max(FWD_REFINE_MARGIN_M, fwdCurv * 2)` (`FWD_REFINE_MARGIN_M = 0.15`).

3. **Zero-allocation `sweepCapsule` & Illinois root solver (`packages/worldgen/src/terrain/ground.ts`, `508` LOC vs `797` allowlist cap):**
   - Replaced per-step and per-sweep `{ ts0, s, u, h }` / `{ tMax }` temporary allocations with pre-allocated sweep scratch structs (`scrFrom`, `scrTo`, `scrStart`, `scrTarget`, `scrProbe`, `scrRim`) and allocation-free `posAtFractionInto`, `safeNormaliseGroundPosInto`, and `resolvePenetrationInto`.
   - Replaced fixed `20`-step midpoint bisection with tracked-`cPrev` Illinois secant refinement plus a midpoint safeguard every 4th iteration (`(b & 3) !== 3`, max `BISECT_ITERS = 20`, position tolerance `BISECT_POS_TOL_M = 2e-5` m `= 0.02 mm`), preserving the `-1e-9` crossing gate and penetrating-side normal sampling.

4. **Tests (`packages/worldgen/src/terrain/ground-sweep-cache.test.ts`, `195` LOC):**
   - Added `reuses padded CarveSet across nearby walks with 0-ULP parity and zero cross-ring leakage` verifying strict `Object.is` parity against fresh `groundFromHeight` across `presets.great`, `presets.tuned`, `> 96 m` walks, `ts0 = 0 / tilesAround0 - 1` ring seams, and interleaved dual-ring calls.

## Measurements

### Benchmark (`packages/worldgen/src/terrain/terrain.bench.ts` — `ground.sweepCapsule pure-ts` on `bench-great`)

- Baseline (`2d34add83`): `1,798.48 hz`, `min = 0.5361 ms`, `max = 0.6868 ms`, `mean = 0.5569 ms`, `p75 = 0.5582 ms` (`81` samples).
- Optimized (after algorithmic work, pre-file-split): `9,874.11 hz` (`5.49x`), `min = 0.0957 ms`, `max = 0.1495 ms`, `mean = 0.1014 ms` (`5.49x`), `p75 = 0.1034 ms` (`5.40x`) (`444` samples).
- Final split (`vitest bench ... -t "terrain/context"`): `10,297.87 hz` (`5.73x`), `min = 0.0899 ms`, `p75 = 0.0979 ms` (`5.70x`), `mean = 0.1783 ms` (includes 1 GC sample `max = 15.8598 ms`, `284` samples).

### Warm Per-Scenario Micro-Profile (`groundFor(presets.great)`)

- `benchSweep` (`100 m` march): `379.73 us` (`959` calls) -> `105.64 us` (`329` calls, `3.59x`).
- `airSweep` (`h = gh + 20 m`): `378.72 us` (`955` calls) -> `51.13 us` (`202` calls, `7.41x`, zero position/normal error).
- `walkSweep` (`0.15 m` moving walk step): `12.49 us` (`26` calls) -> `7.20 us` (`1.73x`).
- `statSweep` (`dist = 0`): `9.61 us` (`20` calls) -> `5.58 us` (`1.72x`).

### Accuracy & 0-ULP Parity

- 204-sweep terrain ablation across grounded, grazing, and airborne trajectories vs pre-optimization `ground.ts`: `maxPosErr = 0.000135 m` (`0.135 mm`), `maxNormDelta = 0.000121`.
- Randomized fine-region emptiness test: ~`404 / 500` boxes skipped `carveInSet` with `Object.is` bit-identical (`0-ULP`) height values across all points.

## Verification

- `pnpm --filter @arcward/worldgen lint`: passed (`Checked 660 files`, `0` errors; 1 pre-existing warning in untouched `src/terrain/wasm/shared.ts`).
- `pnpm --filter @arcward/worldgen typecheck`: passed (`0` errors).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/ground.test.ts src/terrain/ground-sweep-cache.test.ts src/terrain/guards.test.ts src/terrain/wasm-scalar.test.ts`: `4/4` files, `24/24` tests passed (`wasm-scalar.test.ts`: `heightAt=2.631 us, sweepCapsule=0.125 ms, raycastGround=0.988 ms`).
- `pnpm --filter @arcward/worldgen test:node`: `170 passed | 1 skipped (171)` test files, `940 passed | 1 skipped (941)` tests in `44.24s` (skipped: unrelated `src/overview/picture.test.ts`).
- Stage 1 full off-GPU strict `pnpm check --strict --browser=none` passed on pre-merge head `bc61632ff` in `89 s` (`14/14` uncached Turbo tasks, `repo checks` `23/23`, `bundle-budget: passed`).
- Stage 2 strict Metal 3 browser verification (`pnpm check --strict`) runs on the final merged PR head under `[chromium-slot]`; exact-head receipt recorded on PR #6127.
