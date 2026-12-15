# perf(render/world-markings): accelerate buildStampAtlasTexture TS fallback + f32x4 SIMD atlas-kernel.wat and cut WASM RAM 22->6 pages

- Issue: #6710 (Refs #5376)
- Role: `[antigravity worker]`
- Branch: `antigravity/perf-world-markings-atlas`

## Changes

1. **ALGO_TS_FIRST (`packages/render/src/world-markings/atlas.ts` + `atlas-ts-raster.ts`):**
   - Extracted pure-TS scanline SDF rasterizers into `atlas-ts-raster.ts` (`588` LOC), shrinking `atlas.ts` from `733` LOC to `331` LOC.
   - Eliminated per-pixel `?? 0` / `?? 10` nullish fallbacks in inner raster/stipple loops (`as number`).
   - Added scanline x-narrowing for diagonal/vertical `rasterSegment`, `rasterCircle`, `rasterWave`, and Case 6 (`sun`), plus hollow-interior row-interval skipping for `rasterRing` and Cases 8/9/14 (`diamond`, `octagon`, `hex`).
   - Hoisted tile/row grain-hash integer bases (`Math.imul`), `INV_U32`, and valid `(-1, 1)` margin index ranges (`pxStart..pxEnd`, `pyStart..pyEnd`) out of the stipple finalize loop.
   - Verified `0` LSB bit-exact FNV-1a parity against the pre-change TS reference across `64`, `128`, `256`, `512`, and `1024`.

2. **RAM Shrink `22 -> 6` Pages + Fixed-Width `v128` SIMD (`packages/render/src/world-markings/wasm/atlas-kernel.wat`, `wasm.ts`, `wasm.test.ts`):**
   - Refactored `atlas-kernel.wat` (`4,064 B <= 4,096 B`, `0` imports, `0` Relaxed SIMD) to rasterize one tile (`0..15`) at a time into `tileOut` (`0x50000..0x5FFFF`, `64 KiB` max for `256x256`) instead of holding a full `1 MiB` `atlasOut` inside WASM linear memory, cutting `(memory (export "mem") 22 22)` (`1,441,792 B` = `1.41 MiB`) down to `(memory (export "mem") 6 6)` (`393,216 B` = `384 KiB`, **`-72.7%` / `-1.00 MiB` RAM**), while preserving the `250 ms` idle instance release (`disposeWorldMarkingsWasmInstance`).
   - Eliminated per-pixel `f64` promote/demote conversions and scalar function calls: vectorized `tileOut` clear, `tileDist` fill, all SDF command loops (`0..9`) via `f32x4` + `$next_span_px` / `$store_min4_m`, and the mineral-grain stipple finalize loop via `i32x4` `$grain_hash4` + `f32x4` smoothstep + `i16x8`/`i8x16` narrowing `i32.store`.
   - Updated `wasm.ts` to bake each of the 16 tiles into `tileOut` and copy row slices into the caller `Uint8Array` (zero-alloc `Uint32Array` word copy when `cell % 4 === 0`, byte fallback for odd `cell` such as `safeSize = 100`).
   - Expanded `wasm.test.ts` parity sweep to `[512, 1024, 256, 128, 100, 64]` (`<= 1` LSB verified across all 6 sizes; `maxDiff=0` at `64`/`100`, `maxDiff=1` on `<= 0.005%` pixels at `128..1024`) and tightened the memory bound test to `6 * 65536` bytes.

## Measurements (Node, Stage 1 off-GPU, post-final edit)

### Design 70 3-Way Comparison & Verdict: **`WAT_KEEP`**

| Workload / Config | Baseline TS | Opt TS (`ALGO_TS_FIRST`) | Baseline WASM (Scalar `22` pg) | Opt WASM (`v128` SIMD `6` pg) | Speedup vs Baseline / Opt TS |
| --- | ---: | ---: | ---: | ---: | --- |
| `128px` (Node loop) | `0.0940 ms` | `0.0730 ms` | `0.0609 ms` (`0.2189 ms` cold) | `0.0374 ms` (`0.3608 ms` cold) | `2.51x` vs base TS / `1.95x` vs opt TS |
| `256px` (Node loop) | `0.2205 ms` | `0.1696 ms` | `0.1744 ms` (`0.3668 ms` cold) | `0.0824 ms` (`0.1955 ms` cold) | `2.68x` vs base TS / `2.06x` vs opt TS |
| `512px` default (Node loop) | `0.9282 ms` | `0.5907 ms` | `0.8236 ms` (`0.9943 ms` cold) | **`0.2625 ms` (`0.4044 ms` cold)** | **`3.54x` vs base TS / `2.25x` vs opt TS (`N_amortize = 1`)** |
| `1024px` (Node loop) | `3.6821 ms` | `2.4367 ms` | `3.4213 ms` (`3.2117 ms` cold) | **`0.9614 ms` (`1.0970 ms` cold)** | **`3.83x` vs base TS / `2.53x` vs opt TS (`N_amortize = 1`)** |
| `vitest bench` `worldMarkings.atlas 128px` | `0.0643 ms` | `0.0546 ms` | `0.0517 ms` | **`0.0270 ms`** | **`2.38x` vs base TS / `2.03x` vs opt TS (`37,597 Hz`)** |
| `atlas.test.ts` `512x512` `measureBudget` | — | — | `0.78 ms` | **`0.30 ms`** (budget `4 ms`) | **`2.60x` faster** |
| Linear memory | `0` pg | `0` pg | `22` pg (`1.41 MiB`) | **`6` pg (`384 KiB`, `250 ms` idle release -> `0`)** | **`-72.7%` (`-1.00 MiB`)** |

## Verification Receipts

- `node packages/render/src/world-markings/wasm/build.ts --check`: `atlas-kernel.wasm: 4064 bytes (<= 4096)`, passed.
- `pnpm --filter @arcward/render exec biome check src/world-markings`: `13` files, `0` warnings/errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/world-markings/`: `3/3` files, `21/21` tests passed.
- `pnpm --filter @arcward/tool-check test`: `31/31` files, `233/233` tests passed (incl. `wasm-bounds`, `wasm-simd-fallback`, `ratchets`, `no-model-names`, `ip-hygiene`).
- Stage 1 off-GPU (`be4a1a51f`, `0` Chromium): `pnpm check passed on be4a1a51f in 46 s` (`24/24` repo checks in `5.0 s`, `7/7` Turbo tasks incl. `@arcward/web:test:node` `476/476` files / `2,909/2,909` tests, `bundle-budget: passed`).
- Stage 2 code head (`026100768`, `MAIN_AHEAD_BY=0` on `d44b6f8c6`):
  - `pnpm check passed on 026100768 in 90 s` (`24/24` repo checks in `5.2 s`, `@arcward/render:test:browser` `183+1s/184` files / `570+1s/571` tests in `48.84 s`, `0` failures, `0` reruns).
  - `@arcward/tool-bench:test:browser`: `17/17` tests passed in `22.23 s` (`apple · metal-3`: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.22%`, `ref-into-the-ground` `0.06%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.14%`; 1st run hit known intermittent `#6680` `ref-under-the-plate` `6.44%` settle flake before passing clean).
  - `Workers Builds: arcward`: `completed / success` (`id=152979977856` on identical non-doc tree `026100768`).
