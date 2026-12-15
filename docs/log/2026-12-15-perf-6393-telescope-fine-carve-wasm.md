# 2026-12-15 — Route fine 128x128 telescope border carving through `carveTileGridWasm` (`#6393`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/perf-6393-telescope-fine-carve-wasm`
- **Issue:** `Closes #6393`
- **PR:** `#6397`

## Changes

1. **`packages/worldgen/src/telescope/view-carve-mask.ts`** & **`packages/worldgen/src/telescope/view-carve.ts`**:
   - Added pooled scratch buffers (`scrSubColSAbs`, `scrSubBaseH`, `scrSubOutH`, `scrWasmBorder`, `scrWasmWater`) and `carveFineTelescopeBorderWasm(...)` using `0` new WASM bytes.
   - Splits the `130 x 130` (`W = 130 = 2 * TILE_MATERIAL_SAMPLES`) fine telescope border across `2 x 2 = 4` `67 x 67` sub-tiles routed through existing `carveTileGridWasm`, writing `f32`-precision heights into `scrWasmBorder` and water kinds into `scrWasmWater` while keeping the uncarved `f64` base heights intact in `border`.
   - Falls back cleanly to `carveFineTelescopeBorder` when WASM is disabled (`setForceTelescopeWasmFallback(true)` / unavailable), `fg.blocksAround < 3`, or any row straddles/clamps at `±halfWidthM`.
2. **`packages/worldgen/src/telescope/view.ts`**:
   - Calls `carveFineTelescopeBorderWasm` on the `fine` path and passes `scrWasmBorder` / `scrWasmWater` into `composeTelescopeWasm`.
   - Resolves exact `f64` `minHeightM` / `maxHeightM` (using the monotonicity of `Math.fround`) by evaluating `carveInSet` on just the min/max candidate pixels (`heights[k] === minF32 || heights[k] === maxF32`) before `clearCarveSet`, preserving strict `0-ULP` parity against pure-TS `telescopeView`.
3. **`packages/worldgen/src/telescope/wasm/wasm.test.ts`** & **`packages/worldgen/src/telescope/telescope-view.test.ts`**:
   - Added fine river-valley (`tuned` `{ ts0: 500_000, s: 120, u: 0 }`, `widthM = 4_000`), `s = 0` wrap-seam, `bishop`, and rim-straddling fine-view `0-ULP` parity cases in `wasm.test.ts`, plus `carveFineTelescopeBorderWasm` parity checks in `telescope-view.test.ts`.

## Measurements & Verification

- **Fine river-valley carving (`tuned` `{ ts0: 500_000, s: 120, u: 0 }`, `widthM = 4_000`, `12,524/16,900` masked texels):**
  - `carveFineTelescopeBorder` (JS): `6.347 ms` -> `carveFineTelescopeBorderWasm` (`2x2 carveTileGridWasm`): **`0.390 ms`** (**`16.3x` faster**, `0` new WASM bytes).
  - Full `telescopeView` (`4_000 m`, `128x128` fine): **`2.761 ms`** (`0-ULP` parity).
- **`bench:logic` (`vitest bench --run --project "node (bench)" src/life/life.bench.ts`):**
  - `telescope(view+patch)` (which exercises `widthM = 24_000`, `far-zoom` uncarved `256x256` view + far patch): before `5.8382 ms` WASM / `49.0551 ms` pure-TS (`8.40x`) -> after `5.9903 ms` WASM / `50.0034 ms` pure-TS (`8.35x`, unchanged since `24_000 m` does not enter the `fine <= 64 m/texel` path).
- **Stage 1 off-GPU strict check:** `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (see PR `#6397` comment).
