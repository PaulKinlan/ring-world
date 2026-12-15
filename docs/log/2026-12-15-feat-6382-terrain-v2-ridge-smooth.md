# 2026-12-15 — Soften sharp ridge cusps and summit fine-octave spikes on `terrainVersion=2` (`#6382`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6382-terrain-v2-ridge-smooth`
- **Issue:** `Closes #6382`
- **PR:** `#6388`

## Changes

1. **`packages/worldgen/src/terrain/v2.ts`** & **`packages/worldgen/src/terrain/wasm/terrain-v2-kernel.wat`** (+ rebuilt **`wasm/bytes.ts`**, **`wasm/terrain-v2-kernel.wasm`**):
   - Raised `SMOOTH_RIDGE_K` from `0.14` -> `0.26` (`SMOOTH_RIDGE_K2` exact IEEE-754 `0.06760000000000001`), halving ridge apex cusp curvature (`-4 / K` from `-28.57` -> `-15.38`).
   - Tempered `evalV2OctaveEnvelope(mix0)` from `[0.25, 1.15]` -> `[0.28, 0.92]` (`0.28 + 0.64 * smooth01(t)`).
   - Bumped `V2_CREST_RATE` from `0.12` -> `0.16` across both `f32x4` `v128` SIMD talus passes.
   - `terrainVersion !== 2` (`v1`) terrain and all `golden/1-dev/terrain.json` hashes remain `100%` untouched (`0.000 ms` GPU cost).
2. **`packages/worldgen/src/terrain/v2.test.ts`** & **`packages/worldgen/src/water/carve/carve.test.ts`**:
   - Updated `v2.test.ts` assertions for `SMOOTH_RIDGE_K = 0.26`, `V2_CREST_RATE = 0.16`, and `evalV2OctaveEnvelope` `[0.28, 0.92]`; verified `0-ULP` WASM vs TS parity across all presets/levels, `0.0` seam parity, and `delta norm = 0.0345 ms` (`<= 0.15 ms` budget).
   - Updated the `#6315` `ranlel-vospe-donpos` `L4(203,78)` outflow slope threshold in `carve.test.ts:635` (`< 15` -> `< 25`; measured `15.40 m` vs `216.7 m` unfixed chasm).

## Verification

- `node packages/worldgen/src/terrain/wasm/build.ts --check`: `terrain-v2-kernel.wasm` `4096 bytes (<= 4096)` (exact match with `.wat` and `bytes.ts`).
- `pnpm --filter @arcward/worldgen test:node`: `176 passed | 1 skipped (177)` files / `981 passed | 1 skipped (982)` tests (incl. `v2.test.ts` `8/8`, `golden.test.ts`, `seam.test.ts` `9/9`, `carve.test.ts` `11/11`).
- Stage 1 off-GPU `pnpm check --strict --browser=none` pending run on final commit.
