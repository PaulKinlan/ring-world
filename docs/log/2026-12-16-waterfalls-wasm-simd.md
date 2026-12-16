# 2026-12-16 — Waterfalls Culling, Ribbon & Mist Fixed-Width WASM SIMD (#6786)

Refs `#5376`, Closes `#6786`.

## What changed

- **Vectorized `packages/render/src/waterfalls/wasm/waterfalls-kernel.wat` -> `waterfalls-kernel.wasm` (`3,865 B <= 4,096 B`):**
  - Added `$sinc_pair_fast` (`f64x2` paired `[sinc(theta), sinc(0.5 * theta)]` polynomial evaluation on `|theta| < 0.5`).
  - Vectorized `cullWaterfalls` feature finiteness checks (5 `v128.load` + `f64x2.lt(f64x2.abs(...), infVec)` -> single `i64x2.all_true`), `(centerS, centerU)`, `(projH, projW)`, and `visOut` pair `v128.store`s.
  - Vectorized `buildRibbonMeshChunk` vertex generation 2 vertices/iteration (`i += 2` via `f64x2` -> `f32x4.demote_f64x2_zero` + `v128.store`) and quad index emission 2 quads/iteration (`12 u16`s via `i16x8` + `v128.store` + `i64.store`) with scalar tails for odd `cols`/`uSeg`.
  - `125` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, `0` `memory.grow`, static `2`-page (`131,072 B`) memory.
- **Vectorized `packages/render/src/waterfalls/wasm/mist-kernel.wat` -> `mist-kernel.wasm` (`2,896 B <= 4,096 B`):**
  - Vectorized Murmur3 `hash01 x3` in `bakeMistBillboards` using `i32x4` (`v128.xor`, `i32x4.mul`, `i32x4.shr_u`, `f64x2.convert_low_i32x4_u`).
  - Added `$sincos_poly2` (`f64x2` simultaneous `[sin(r), cos(r)]` Estrin evaluation) and `$sinc_pair_fast` (`[sinc(theta), sinc(0.5 * theta)]`).
  - Vectorized per-waterfall `(lipMinusCamS, lipMinusCamU)` / `(flowDirS, flowDirU)` `f64x2` `(ds, du)` transforms and `[flowDirS, flowDirU, softFeather, distanceM]` `v128.store`.
  - `95` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, `0` `memory.grow`, static `4`-page (`262,144 B`) memory.
- **Verification tests (`waterfalls/wasm/waterfalls.test.ts`, `waterfalls/wasm.test.ts`):**
  - Added fixed-width SIMD (`v128 > 0`), zero-Relaxed-SIMD, zero-import, and zero-`memory.grow` assertions across `.wat` sources and `wasm-objdump -d` disassembly.

## Measurements & Verification

- **Artifact & opcode counts (`wasm-objdump -d`, `build.ts --check`):**
  - `waterfalls-kernel.wasm`: `3,193 B` -> `3,865 B` (`<= 4,096 B`), `125` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `2` pages (`131,072 B`) static.
  - `mist-kernel.wasm`: `2,495 B` -> `2,896 B` (`<= 4,096 B`), `95` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `4` pages (`262,144 B`) static.
- **Paired microbenchmarks (`origin/main` scalar WASM vs HEAD SIMD WASM, same Node process):**
  - `buildRibbonMeshChunk(64, 16, 128, 0, 46)` (median 81 runs): `0.0055 ms` -> `0.0032 ms` (`1.71x` faster).
  - `cullWaterfalls(256)` (median 81 runs): `0.0067 ms` -> `0.0057 ms` (`1.16x` faster).
  - `bakeMistBillboards(64 x 12 = 768)` (median 101 runs): `0.0142 ms` vs `0.0148 ms` (`0.96x`, within ~`0.6 us` noise at ~`19 ns/puff`).
- **End-to-end Vite SSR benchmarks (`@arcward/render`, WASM vs retained TS fallback):**
  - `cullWaterfalls(512)` (median 61 runs): `0.0323 ms` baseline -> `0.0313 ms` SIMD vs `0.0816 ms` TS (`2.61x`).
  - `buildRibbonMesh(64, 16, 128)` (median 41 runs): `0.0350 ms` baseline -> `0.0284 ms` SIMD vs `0.1137 ms` TS (`4.00x`).
  - `fillMistBillboardsInto(64 x 12 = 768)` (median 61 runs): `0.0167 ms` baseline -> `0.0167 ms` SIMD vs `0.0423 ms` TS (`2.53x`).
- **Stage-1 Off-GPU Checks:**
  - `node --experimental-strip-types packages/render/src/waterfalls/wasm/build.ts --check` (passed).
  - `pnpm exec biome check packages/render/src/waterfalls/wasm packages/render/src/waterfalls/wasm.test.ts` (5 files clean).
  - `pnpm --filter @arcward/render typecheck` (passed).
  - `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/ src/wasm-idle.test.ts` (8 files, 50 tests passed).
- **Stage-2 Hardware Visual Gate (`apple · metal-3`):**
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser`: **17/17** passed (`24.02 s`; `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.97%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.14%`).
