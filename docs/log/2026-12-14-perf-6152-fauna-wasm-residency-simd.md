# 2026-12-14 — `perf(sim/fauna)`: keep fauna WASM SoA resident across ticks and expand `v128` SIMD (`#6152`)

- **Issue:** Closes #6152 (refs #5376)
- **Branch:** `antigravity/perf-6152-fauna-wasm-residency-simd`
- **PR:** #6154
- **Scope:** Strictly `packages/sim/src/fauna/**` and this log file (zero `packages/core`, `packages/worldgen`, `packages/sim/src/ecology`, or `pnpm-lock.yaml` edits).

## Root Cause Findings (Baseline `origin/main` `e360f9de0`)

Profiling `stepFauna`, `stepCreaturesInPlace`, and `herdWasm.steerHerds` under Node Vite SSR showed three main drivers of `fauna` tick time across `sim-tick.bench.ts` (`45.22-79.66 us/tick` WASM, `103.50-125.67 us/tick` TS):

1. **Redundant `glider` terrain queries:** `fauna-kernel.wat` and `steering-ts.ts` both invalidated the staggered terrain height cache after only `0.8 m` of horizontal movement regardless of `bodyPlan`. High-altitude gliders (`22-53 m` above terrain) accounted for `74-82%` of all `ground.heightAt` queries (`~1.0-1.3 us/call`) purely to re-verify a `>= 15 m` sky clearance margin.
2. **Per-tick JS <-> WASM SoA marshaling:** `wasm/index.ts:stepFull` re-uploaded 17 creature/`groundCache` arrays (`bufTs0..outBehavior`, `cacheGroundH..cacheHas`) and `herdBaseH` every tick and copied `groundCache` back out even across steady ticks with unchanged topology/cache; `herd-wasm/runtime.ts:steerHerds` likewise re-uploaded all 8 herd arrays and scanned ecology cells even when herds were unchanged; `materializeAndCullWindow` probed `activeGround.heightAt` once per spawned glider instead of once per glider herd.
3. **Scalar tail in `fauna-kernel.wat`:** Separation, herd-anchor tether, `vAlign`, and `vCoh` accumulation were mixed scalar/vector lanes rather than unified `f64x2` `v128` accumulation inside Pass 2.

## Changes Implemented

- **`packages/sim/src/fauna/wasm/fauna-kernel.wat`, `fauna-kernel.wasm`, `bytes.ts`, `packages/sim/src/fauna/steering-ts.ts`:**
  - Expanded Fixed-Width `v128` SIMD (`f64x2` `$vSteer` vectorizing separation, herd tether, and normalized `vAlign`/`vCoh` terms), inlined `$norm_tile_s`, and pruned redundant globals (`4,093 B -> 4,073 B`, strictly `<= 4,096 B`, `0` imports, `0` Relaxed SIMD).
  - Updated glider horizontal terrain-cache invalidation threshold from `0.8 m` to `8.0 m` identically in both `fauna-kernel.wat` and `steering-ts.ts` (`0-ULP` bit-exact), keeping surface/burrower/shoaler thresholds at `0.8 m`.
- **`packages/sim/src/fauna/wasm-residency.ts`, `wasm/layout.ts`, `wasm/index.ts`, `herd-wasm/layout.ts`, `herd-wasm/runtime.ts`:**
  - Added `FaunaWasmResidency` tracking `bufGen`, `cacheGen`, `herdGen`, and lazy `cacheInWasm` state per world, plus `registerFaunaWasmEvictor`/`evictAllFaunaWasmResidency` for clean multi-world eviction (`#1445`) and test fallback toggling (`setFaunaWasmDisabledForTest` / `setFaunaHerdWasmDisabledForTest`).
  - Split `reuseBufIn` vs `reuseCacheIn` in `wasm/index.ts` so `bufGen`-only updates (e.g., `triggerFaunaCall`) never overwrite WASM-resident `groundCache` with stale JS cache, kept `groundCache` resident across steady ticks with a reusable `flushResidentCache` callback (zero per-tick closures), and extracted layout/non-standard helpers into `wasm/layout.ts` and `herd-wasm/layout.ts` so all files remain within LOC budgets.
  - Added `reuseHerdsIn` residency skip in `herd-wasm/runtime.ts` and 4-wide unrolled `totalBioQ16` accumulation.
- **`packages/sim/src/fauna/materialize.ts`, `local-window.ts`, `steering.ts`, `state.ts`:**
  - Extracted `materializeAndCullWindow` and swap helpers into `materialize.ts` (`258` LOC) with `du` pre-filtering, lazy `flushFaunaGroundCacheIfResident` on real culls/spawns, single-per-herd anchor `activeGround.heightAt` for gliders, and generation bumps in `state.ts` across world setup, calls, scatters, reloads, and resets.
- **`packages/sim/src/fauna/wasm-residency.test.ts`:**
  - Added 4 contract/parity tests covering `0-ULP` equality across steady ticks, interactive scatter/beckon/soothe calls, `+576 m` cell-boundary jumps, interleaved dual-world residency with mid-run WASM/TS toggling, `8.0 m` glider cache behavior, and binary/WAT caps.

## Verification & Measured Benchmarks

All benchmarks run on Node (`vitest bench --project "node (bench)"`) after the final edit:

### `sim-tick.bench.ts` (`fauna` system & whole 25-system `sim-tick` WASM `p50`)

| Scenario | Baseline `fauna` WASM | After `fauna` WASM | Delta (`fauna`) | Whole-tick WASM `p50` | Speedup vs TS |
|---|---:|---:|---:|---:|---:|
| `stationary` | `54.53 us` | `44.29 us` | `-18.8%` | `113.77 us` (`5.69%`) | `1.98x` (`87.54 us` TS) |
| `cruise-60mps` | `45.22 us` | `36.39 us` | `-19.5%` | `82.75 us` (`4.14%`) | `2.60x` (`94.44 us` TS) |
| `fast-flight-150mps` | `53.67 us` | `42.97 us` | `-19.9%` | `79.58 us` (`3.98%`) | `1.73x` (`74.25 us` TS) |
| `cell-boundary-crossing` | `79.66 us` | `67.72 us` | `-15.0%` | `113.23 us` (`5.66%`) | `1.57x` (`106.46 us` TS) |

*(Mid-run quiet isolated `sim-tick` also recorded `42.04 us`, `35.23 us`, `40.38 us`, and `65.46 us`.)*

### `living-systems.bench.ts` (`fauna` kernels)

- `advanceHerds(72)`: TS `6.00 us` vs WASM `1.03 us` (`5.81x`).
- `stepCreatures(192/72)`: TS `48.64 us` vs WASM `13.85 us` (`3.51x`, down from `15.57 us` baseline).
- `stepFauna(150 m/s)`: TS `103.64 us` vs WASM `56.55 us` (`1.83x`).

### File & Kernel Sizes

- `fauna-kernel.wasm`: `4,073 B` (`<= 4,096 B`, `0` imports, `0` Relaxed SIMD).
- `herd-kernel.wasm`: `4,074 B` (`<= 4,096 B`, `0` imports).
- Line counts: `state.ts` `1,526` (`<= 1,539`), `steering.ts` `333` (`<= 640`), `herd-wasm/runtime.ts` `592` (`<= 600`), `wasm/index.ts` `562` (`<= 600`), `steering-ts.ts` `485`, `local-window.ts` `418`, `wasm-residency.test.ts` `299`, `materialize.ts` `258`, `wasm/layout.ts` `220`, `herd-wasm/layout.ts` `86`, `wasm-residency.ts` `69`.

### Checks

- `node packages/sim/src/fauna/wasm/build.ts --check` & `herd-wasm/build.ts --check`: PASS.
- `pnpm --filter @arcward/sim typecheck` & `lint`: PASS (`509` files, `0` warnings).
- `pnpm --filter @arcward/sim exec vitest run --project node src/fauna`: `6/6` files, `42/42` tests PASS (`0-ULP` parity).
- `pnpm --filter @arcward/sim test:node`: `119 passed | 1 skipped (120)` files, `912 passed | 1 skipped (913)` tests PASS in `20.64 s`.
- Stage 2 strict Metal 3 browser check (`pnpm check --strict`): pending `[chromium-slot]` turn.
