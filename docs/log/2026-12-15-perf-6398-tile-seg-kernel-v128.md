# 2026-12-15 — Vectorize `tile-seg-kernel.wat` valley/distance pass with 2-column `f64x2` `v128` SIMD (`#6398`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/perf-6398-tile-seg-kernel-v128`
- **Issue:** `Closes #6398`
- **PR:** `#6400`

## Changes

1. **`packages/worldgen/src/water/carve/tile-wasm/tile-seg-kernel.wat`** (+ rebuilt **`bytes.ts`**, **`tile-seg-kernel.wasm`**):
   - Compiled `tile-seg-kernel.wasm` = **`3,935 B <= 4,096 B`** (`161 B` headroom, zero imports, static 9-page memory, `build.ts --check` verified).
   - Replaced scalar `$lerp` / `$smoothstep` with `f64x2` `v128` SIMD `$lerp2` and `$smoothstep2` preserving exact IEEE-754 `0-ULP` bit-for-bit operation order (including NaN and `t < 0.5` checks).
   - Vectorized `applySegments` across 2 columns `(c, c+1)` per step in `f64x2` `v128` SIMD:
     - Hoisted segment constants (`ax2`, `dx2`, `dy2`, `len2_2`, `len2v`, `minXr2`, `maxXr2`, `ha2`, `hb2`, `sa2`, `sb2`, `da2`, `db2`, `valley2`, `m1 * 4`, `m2 * 10.392`) and row terms (`pySq2`, `pyDy2`, `dxPy2`, `eySq2`).
     - Safe unconditional `v128.load` on `COL_RS[67]` and `BASE_H[4489]` (both arrays have 8-byte padding before the next static region) combined with `(select $allMask $lane0Mask (i32.lt_s $c $c1))` for zero-branch odd-tail masking.
     - Branch-skipping `v128.any_true` guards for bounding-box (`inBoxMask`), `mMid`/`mLe0`/`mGe1`, early valley cutoff (`activeMask`), and levee/fade blocks, delegating per-active-lane contributor/water commits to `$commitCol`.
2. **`packages/worldgen/src/water/carve/tile-wasm/wasm.test.ts`**:
   - Added `f64x2.` / `v128.` source assertions on `tile-seg-kernel.wat` and a boundary odd-tail single-column test at `c0 = c1 = 66, r0 = r1 = 66` (`idx = 4488`).

## Measurements & Verification

- **Direct `applySegments(16)` A/B benchmark (`origin/main@2f4bbc436` scalar vs `f64x2` `v128`):**
  - `origin/main` scalar (`3,350 B`): `1,113.71 us` -> `v128` SIMD (`3,935 B`): **`533.28 us`** (**`2.09x` faster**, `0` height/water diffs).
- **`water.bench.ts` (`carveTileGrid` dry bench spot):**
  - Baseline `22.0 us` WASM (`646.8 us` pure-TS, `29.36x`) -> after `25.2 us` WASM (`692.5 us` pure-TS, `27.43x`; note `water.bench.ts` evaluates a dry `anyWater: false` tile spot).
- **WASM & Unit tests:**
  - `node packages/worldgen/src/water/carve/tile-wasm/build.ts --check`: `tile-gully-lake-kernel.wasm: 3994 bytes (<= 4096)`, `tile-seg-kernel.wasm: 3935 bytes (<= 4096)`.
  - `src/water/carve/tile-wasm/wasm.test.ts`: `4/4` passed (`0-ULP` parity across all 5 ring classes, rivers, lakes, wraps, rims, LODs, and adversarial 3+ overlap confluences).
  - Stage 1 off-GPU `pnpm check --strict --browser=none` run on final commit (see PR `#6400` comment).
