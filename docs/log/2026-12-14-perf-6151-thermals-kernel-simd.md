# 2026-12-14 — `perf(sim/thermals)`: Fixed-Width `v128` SIMD + Field/Cache Fast Paths (`#6151`)

- **Branch:** `antigravity/perf-6151-thermals-kernel-simd`
- **PR:** `#6236` (replaces closed pre-rewrite `#6157`, `Closes #6151`)
- **Owner / Scope:** `packages/sim/src/thermals/**`, `docs/log/2026-12-14-perf-6151-thermals-kernel-simd.md`

## Changes

1. **Fixed-Width `v128` SIMD in `packages/sim/src/thermals/wasm/thermals-kernel.wat` (`0` Relaxed SIMD, `2,554 B <= 4,096 B`, bounded `2..16` pages):**
   - Vectorized `evalThermalColumnsBatch` to evaluate 2 columns per iteration using 16-byte-aligned `f64x2` (`v128.load`) across validity + vertical band screening (`v128.any_true` early skip), vectorized 2-wide `$delta_pos_s_x2` (`f64x2.trunc` modulo + wrap), `distSq < maxR2` radius culling (`v128.any_true` early skip), radial cubic falloff, and `$smoothstep_x2`, extracting lanes in index order to preserve `0-ULP` IEEE-754 parity.
   - Vectorized `scanRimCascadeSide` PRNG step with 4-lane `i32x4` SplitMix32 (`i32x4.add`/`xor`/`mul`/`shr_u` + `f64x2.convert_low_i32x4_u`) and hoisted `needDedup` outside the cell scan when `2 * spanCells + 1 <= cellCount`.
2. **Tail-slot safety & SoA pack fast path in `packages/sim/src/thermals/wasm/index.ts`:**
   - Zero `rt.colRadius[count] = 0` for odd batch counts `< 512` so unused lane-1 slots never leak stale previous-batch values into `evalThermalColumnsBatch`.
   - Avoid per-column `wrapPosForWasm` scratch mutation in `packColumnsRange` when trusted SoA pool entries already sit in canonical `[0, tilesPerRing)` x `[0, 64)`.
3. **Zero-ULP fast paths in `packages/sim/src/thermals/field.ts` & `packages/sim/src/thermals/feature-cache.ts`:**
   - `evaluateTerminatorThermal`: evaluate `ceilingM` / `altFactor` bounds and single-sample `penumbra <= TERMINATOR_PENUMBRA_EPS` before invoking the `+/-dtProbe` and `+/-dtMacro` `lightAtInto` calls.
   - `collectThermalColumns`: fast rim-belt distance check (`beltInnerU - Math.abs(pos.u) > maxCascadeReachM`) skips rim-cascade setup & WASM dispatch in the ring interior; empty `features` skips tuning clamping; `evaluateThermalField` skips `writeWrappedPos` & WASM dispatch when `columns.length === 0`.
   - `feature-cache.ts`: precompute `featureAbsS: Float64Array` per cached window to avoid repeated `wrapThermalAbsS` calls on window hits.
4. **Tests (`packages/sim/src/thermals/wasm/wasm.test.ts`):**
   - Added verification that `thermals-kernel.wat` uses Fixed-Width `f64x2.` / `i32x4.` SIMD with zero `relaxed_` instructions, plus `0-ULP` parity across odd & boundary column counts (`511, 17, 3, 1, 512, 513`) immediately after saturating all `512` WASM slots.

## Measurements (Node, post-edit vs pre-edit)

### Microbenchmarks (`packages/sim/src/thermals/wasm/wasm.test.ts`, `thermals.test.ts`)

| Benchmark | Before (`origin/main`) | After (`#6151`) | Speedup vs TS |
|---|---:|---:|---:|
| `113-col field` (`evaluateThermalField` WASM) | `2.80 us` | `2.00 us` (`TS 6.93 us`) | `3.47x` (`1.40x` faster WASM) |
| `scanRim24km` (`collectThermalColumns` WASM) | `2.03 us` | `1.97 us` (`TS 5.73 us`) | `2.90x` |
| Steady-state field + glide (`1000` ticks) | `3.39 us/tick` | `2.82 us/tick` | — |

### Whole-Sim `sim-tick.bench.ts` (`25` systems, `2000 us` budget)

| Scenario | Before WASM `thermals` | After WASM `thermals` | After Pure TS `thermals` | Full Tick WASM `p50` |
|---|---:|---:|---:|---:|
| `stationary` | `15.13 us` | `15.29 us` | `19.04 us` (`1.25x`) | `118.08 us` |
| `cruise-60mps` | `11.41 us` | `10.61 us` | `16.23 us` (`1.53x`) | `89.23 us` |
| `fast-flight-150mps` | `11.73 us` | `10.60 us` | `11.73 us` (`1.11x`) | `88.48 us` |
| `cell-boundary-crossing` | `64.16 us` | `63.62 us` | `77.56 us` (`1.22x`) | `135.15 us` |

*(Note: in `cell-boundary-crossing`, substep profiling shows ~`15.0 us` in `worldgen` `ground.heightAt` and ~`27.0 us` amortized in `worldgen` `featuresNear(860)` outside `packages/sim/src/thermals/**` ownership.)*

## Checks

- `node packages/sim/src/thermals/wasm/build.ts --check` — `thermals-kernel.wasm: 2554 bytes (<= 4096)`
- `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/wasm/wasm.test.ts src/thermals/thermals.test.ts` — `2/2` files, `26/26` tests PASS
- Stage 1 (`pnpm check --strict --browser=none`) — pending below
