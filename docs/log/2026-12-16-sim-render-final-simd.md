# 2026-12-16 — `perf(sim,render)`: Vectorize final 3 runtime scalar kernels + idle disposal (`#6811`, Refs `#5376`)

## Summary
Vectorized the final three remaining runtime scalar WASM kernels across `@arcward/sim` and `@arcward/render` with fixed-width WebAssembly SIMD (`v128`, `0` Relaxed SIMD opcodes) and added bounded `.unref?.()` idle-instance disposal (`192 KiB -> 0 B` idle while keeping compiled `WebAssembly.Module` cached):

1. **`packages/sim/src/craft/wasm/live-kernel.wat` (`4,019 B -> 4,088 B <= 4,096 B`, `64` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`)**
   - Vectorized horizontal `(S, U)` velocity, acceleration, drag, thrust, RK2 half-steps, velocity clamping (`$clamp_vel2`), and state store/difference checks using `f64x2` / `v128` globals and ops.
   - Wired `1,000 ms` `.unref?.()` idle disposal (`disposeCraftLiveWasmInstance()`, clearing `cachedExports`/`cachedBuffer`/`cachedF64` + packing flags `packInitialized`/`ctrlPackValid` while retaining compiled `cachedModule`) in `packages/sim/src/craft/wasm/live.ts`.

2. **`packages/render/src/craft/wasm/particles-kernel.wat` (`4,068 B -> 4,054 B <= 4,096 B`, `61` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`)**
   - Vectorized dual-salt slot hashing (`i32x4` -> `f32x4` removing scalar `$slot_hash32`), `skim`/`wash`/`accent` color calculations (`f32x4`), and 128-bit instance/uniform packing stores (`v128.store`).
   - Wired `RENDER_WASM_TIER1B_IDLE_MS` (`2,000 ms`) `.unref?.()` idle disposal (`createWasmIdleController` + `disposeCraftParticlesWasmInstance()`, retaining compiled `cachedModule`) in `packages/render/src/craft/wasm.ts`.

3. **`packages/render/src/terrain/synthetic-wasm/synthetic-kernel.wat` (`2,222 B -> 3,088 B <= 4,096 B`, `184` SIMD ops, `0` relaxed, `0` imports, `0 memory.grow`)**
   - Vectorized `$sinTurns2` (2-lane `f64x2` branchless turn-folding + degree-15 Horner polynomial), `$evalHeightCore2` (2-wide height evaluation across `gx = 0,2,...,64` in `generateTile` plus `f32x4.demote_f64x2_zero` packed stores), and 2-wide `f64x2` finite-difference slope/material classification (`f64x2.promote_low_f32x4` + branchless `i64x2` bitselect).
   - Wired `RENDER_WASM_TIER1B_IDLE_MS` (`2,000 ms`) `.unref?.()` idle disposal (`createWasmIdleController` + `disposeSyntheticWasmInstance()`, retaining compiled `cachedModule`) in `packages/render/src/terrain/synthetic-wasm/index.ts`.

## Measurements (before -> after on `origin/main@8e760a2ec`)
- `packages/sim/src/craft/wasm/live-kernel.wasm`: `4,019 B` (`0` SIMD) -> `4,088 B` (`64` fixed-width SIMD ops, `0` relaxed).
  - `[sim/craft-live-wasm]` flat+lake flycycle: `0.365 us` -> `0.180 us` (`2.26x` raw vs TS `1.093 us`); ship: `0.777 us` -> `0.825 us` (`2.17x` raw vs TS `1.790 us`); 16-substep ship: `1.301 us` -> `1.421 us` (`1.59x` raw vs TS `2.267 us`); wavy flycycle: `0.586 us` -> `0.654 us` (`2.05x` raw vs TS `1.344 us`).
- `packages/render/src/craft/wasm/particles-kernel.wasm`: `4,068 B` (`0` SIMD) -> `4,054 B` (`61` fixed-width SIMD ops, `0` relaxed).
  - `[craft-particles-wasm #1792]` per-frame: `0.63 us` -> `0.88 us` normalised (factor `1.00`, real budget `50 us`).
- `packages/render/src/terrain/synthetic-wasm/synthetic-kernel.wasm`: `2,222 B` (`0` SIMD) -> `3,088 B` (`184` fixed-width SIMD ops, `0` relaxed).
  - `[synthetic-wasm]` level-0 `67x67` tile: `norm=0.308 ms` (`raw=0.344 ms`) -> `norm=0.195 ms` (`raw=0.216 ms`, `1.58x` speedup vs `0.60 ms` real budget).

## Verification (Stage-1 off-GPU)
- `node packages/sim/src/craft/wasm/live-build.ts --check`: passed (`4,088 B <= 4,096 B`)
- `node packages/render/src/craft/wasm/build.ts --check`: passed (`4,054 B <= 4,096 B`)
- `node packages/render/src/terrain/synthetic-wasm/build.ts --check`: passed (`3,088 B <= 4,096 B`)
- `vitest` targeted suites: `@arcward/sim` `src/craft/wasm/live.test.ts` (`5/5` passed), `@arcward/render` `src/craft/wasm.test.ts` (`6/6` passed) + `src/terrain/synthetic-wasm.test.ts` (`6/6` passed), including fixed-width SIMD / zero-relaxed assertions and fake-timer idle disposal & module-cached re-instantiation tests.
- `pnpm exec biome check`: passed across all 9 touched `.ts` files.

## Stage-2 Real-GPU Visual Refs (`apple · metal-3`, `@arcward/tool-bench:test:browser`)
- `vitest run visual/visual.test.ts`: `17 passed (17)` (`24.37 s`) on `origin/main@7178cac44` merge (`329e7e60f`):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`)
  - `ref-high-day`: `0.58%` changed (`332/57600` px, mean Δ=`3.22`)
  - `ref-into-the-ground`: `0.03%` changed (`15/57600` px, mean Δ=`3.67`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`)
  - `ref-under-the-plate`: `0.22%` changed (`129/57600` px, mean Δ=`0.77`)

