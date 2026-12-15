# 2026-12-15 — Perf: `tile-gully-lake-kernel.wat` fixed-width SIMD & linear RAM tightening (`#6720`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wat` (`3,994 B`, `0` SIMD, `(memory 4 4)` / `256 KiB`) using fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports) and tighten linear memory / idle lifecycle while preserving exact `0-ULP` IEEE-754 bit-exact parity with `streams.ts` & `valley.ts`.

## Baseline (`origin/main`)
- `tile-gully-lake-kernel.wasm`: `3,994 B` (`<= 4,096 B`), `0` SIMD ops, `0` imports, `(memory 4 4)` (`262,144 B` / `256 KiB`).
- `wasm.test.ts`:
  - `small`: `L0 river=0.314ms vs prior=0.920ms (2.93x)` | `L12=0.236ms vs prior=1.345ms (5.70x)`
  - `great`: `L0 river=0.521ms vs prior=2.658ms (5.11x)` | `L12=0.227ms vs prior=0.656ms (2.89x)`

## Changes
1. **`packages/worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wat`** (+ recompiled `.wasm` & `bytes.ts`):
   - `clearGullyDone`: `16`-byte `v128.store` zeroing across `GULLY_DONE[0..4495]`.
   - `applyGullyRect`: factored `$hermite`, bitwise `ex`/`ey` direction decode, and hoisted row-level `edgeY <= 0` + `band <= 0` bailouts before `$cLoop` (`checkDone == 0`).
   - `evalLakes`: vectorized bilinear weights `[w0, w1]` and `[w2, w3]` in `f64x2` stored to free high scratch (`258176..258207` inside the static `4`-page memory), compacted fine cross-block stencil mask test (`(hasMask ^ doneMask) & bit`), and unrolled coarse weight accumulation.
   - `finalizeSimple`: vectorized height demote/store (`f32x4.demote_f64x2_zero` + `i64.store`) and `min`/`max` reductions (`f32x4.min`/`f32x4.max`), plus `f64x2.lt` + `i64x2.bitmask` water packing across dry/wet paths.
   - Static bounds & hygiene: `4,037 B <= 4,096 B` (`59 B` headroom), `(memory (export "mem") 4 4)` (`262,144 B` static; `LAKE_BATCH_CAP = 256`, `LAKE_HITS_MAX = 3400` preserved), `25` fixed-width WASM SIMD ops (`wasm-objdump`), `0` Relaxed SIMD ops, `0` imports.
2. **`packages/worldgen/src/water/carve/tile-wasm/runtime.ts`**:
   - Wired `createWasmIdleController` from `context/wasm-idle.ts` (`disposeTileCarveWasmInstances()`, `getTileCarveWasmMemoryBytesForTest()`, `idleController.touch()` after carve passes) while retaining compiled `WebAssembly.Module` instances (`cachedGlMod`, `cachedSegMod`) so idle disposal drops `13` linear-memory pages (`851,968 B` / `832 KiB -> 0 B` idle) without recompilation.
   - Kept `runtime.ts` at `1,307` lines (matching `god-files-allowlist.json`).
3. **`packages/worldgen/src/water/carve/tile-wasm/wasm.test.ts`**:
   - Added fixed-width SIMD / `(memory 4 4)` / zero-Relaxed-SIMD checks and fake-timer idle memory lifecycle + `0-ULP` re-hydration parity test (`5/5` tests passing).

## Verification & Measurements
- **Kernel isolated microbenchmark (`node`, BEFORE vs AFTER):**
  - `clear`: `0.21 us -> 0.12 us` (`1.75x`)
  - `finDry`: `1.81 us -> 1.13 us` (`1.60x`)
  - `finWet`: `4.47 us -> 3.01 us` (`1.49x`)
  - `gully`: `15.06 us -> 14.06 us` (`1.07x`)
  - `lakeCoarse(4x18x18)`: `11.74 us -> 12.67 us`
  - `lakeFine(4x18x18)`: `27.66 us -> 18.66 us` (`1.48x`)
- **`wasm.test.ts` (`5/5` passing, `0-ULP` bit-exact parity across all 5 ring classes & LODs):**
  - `small`: `L0 river=0.307ms–0.327ms` (`~3.0x–3.2x` vs TS), `L12=0.229ms–0.253ms` (`~5.4x–5.6x` vs TS)
  - `great`: `L0 river=0.507ms–0.535ms` (`~4.7x–5.1x` vs TS), `L12=0.221ms–0.227ms` (`~3.0x` vs TS)
  - Idle lifecycle: `13` pages (`851,968 B`) -> `0 B` after `1000ms` idle -> re-instantiates cleanly with `0-ULP` parity.
- **Repo / package checks:**
  - `node packages/worldgen/src/water/carve/tile-wasm/build.ts --check`: `4,037 B <= 4,096 B` (`tile-seg-kernel.wasm`: `3,935 B <= 4,096 B`)
  - `biome check` on `packages/worldgen/src/water/carve/tile-wasm/`: pass
  - `@arcward/worldgen` full vitest run (`180 passed | 1 skipped (181)`, `1023 passed | 1 skipped (1024)`) and `@arcward/tool-check` (`31 passed (31)`, `233 passed (233)`)
  - Stage 1 (`--strict --browser=none`, `0` Chromium) on non-doc head `a81a1cc16`: `pnpm check passed on a81a1cc16 in 88 s` (`repo checks: 4.6 s`, `Tasks: 17/17`, `bundle-budget: passed`).
  - `Workers Builds: arcward`: `completed` / `success` on `91a1314d6` (identical non-doc tree).
  - Stage 2 (`pnpm check --strict` with browser tests) on `91a1314d6`: `pnpm check passed on 91a1314d6 in 11 s` (`@arcward/worldgen:test:browser`: `23/23` files, `34/34` tests passed in `3.30s`; `[chromium-perf] generateTile (great): L0 = 0.354 ms, L6 = 0.298 ms`; `(orbital): L0 = 0.393 ms, L6 = 0.270 ms`).
