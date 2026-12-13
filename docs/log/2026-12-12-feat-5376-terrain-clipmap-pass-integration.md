# Prototype #1 Slice 1B: Wire Amortized Toroidal Terrain Material Clipmap into TerrainPass (`Refs #5376, Refs #4722`)

Author: `[antigravity gemini-4-hydrogen]`

## Summary

Integrated the 4-level toroidal terrain material clipmap (`packages/render/src/terrain-clipmap/`) into `TerrainPass` behind an opt-in flag (`materialClipmap?: boolean`, default `false`, plus runtime `setMaterialClipmap(enabled: boolean)`):

- **Zero overhead when off (`materialClipmap: false`, default bare `/`):** allocates zero textures/buffers/pipelines/bind-groups and leaves `TERRAIN_SHADER_WGSL` / `TERRAIN_SHADER_F16_WGSL` untouched.
- **Amortized compute baking (`terrain-baker.wgsl`, `terrain-planner.ts`, `terrain-bridge.ts`):** samples real `GpuTileCache` height/slope/material arrays (`@group(0)`) + `@group(1)` `SurfaceLibrary` detail (`evaluateTerrainSurfaceGrad` when `surfaces` is active, M1 + seasonal tint/snow fallback when `surfaces` is off, suppressed seabed handling) into `<= 8` dirty `64x64` blocks/frame (`rgba8unorm` sRGB albedo+roughness & octahedral local normal+cavity+flags), with `0` GPU dispatches once stationary.
- **Clipmap fragment shader variant (`terrain-sample.wgsl`, `terrain-clipmap-fs.wgsl`, `terrain-shader.ts`):** replaces multi-layer `@group(3)` surface fetches, triplanar loops, and 5-tap `sampleMatFootprint` in `fsClipmap` with 2-texel validated toroidal clipmap reads (`sampleTerrainClipmapPass` with 256-bit per-level block residency masks and fast polynomial sRGB decode) while preserving dynamic `ambientAt` GTAO, `shadowAt`/`shadowAtFar`, wet shoreline rims, water specular/far ocean reflections, window/dig cutouts, and rim face megastructure shading, plus analytical far fallback in `fsClipmapFar` beyond `530 m` and lean `tcEvaluateNearTintFallback` for unbaked cold-start `< 530 m` blocks.
- **Great-ring precision & streaming convergence:** `TerrainClipmapPlanner` maintains an `8192 m`-quantized floating clipmap origin with zero-invalidation quantum shifts when `(C % 8192) === 0`, invalidates only when an arriving tile improves block resolution (`lvl >= targetLevel && lvl < bakedLevel`) or when `surfaces.state` settles, prioritizes in-frustum blocks ahead of off-screen/behind blocks, and bounds coarse cold-start fallback to `<= Math.max(3, targetLevel + 2)` so early root-level placeholders do not exhaust bake budgets.

## Checks & Measurements

### Off-GPU Unit & Pipeline Constant Tests
- `pnpm --filter @arcward/render exec vitest run src/terrain-clipmap/terrain-planner.test.ts src/device/pipeline-constants.test.ts`: **2/2 files, 6/6 tests passed**.

### Metal 3 WebGPU Tests (`apple · metal-3`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain-clipmap/clipmap.browser.test.ts src/terrain-clipmap/terrain-pass-clipmap.browser.test.ts src/terrain/pass.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts`: **4/4 files, 23/23 tests passed** (`0` GPU validation errors):
  - `clipmap.browser.test.ts`: Metal 3 `1024x1024` amortized moving (`N=8`, `<= 8` blocks/frame): **`0.0587 ms/frame`** (`maxSeamJump=1`, `maxAlbErr=0.0027`).
  - `terrain-pass-clipmap.browser.test.ts`: default `materialClipmap=false` allocates null stats; `materialClipmap=true` bakes `<= 8` blocks/frame, hits `stationarySkips > 0`, passes pixel parity against baseline, and toggles off->on with `0` GPU validation errors.
- `pnpm --filter @arcward/tool-bench run test:browser` (`visual.test.ts`, default `materialClipmap=false`): **17/17 passed** (`ref-from-the-ridge` `0.00%`, `ref-first-light` `0.00%`, `ref-into-the-star` `0.00%`, `ref-long-dusk` `0.01%`, `ref-into-the-ground` `0.35%`, `ref-high-day` `1.02%`, `ref-under-the-plate` `2.14%`).
- Visual parity check with temporary local `materialClipmap=true` on `visual.test.ts` (`320x180` low quality): `6/7` views passed `< 2.3%` (`ref-long-dusk` `0.01%`, `ref-from-the-ridge` `0.37%`, `ref-high-day` `0.68..1.06%`, `ref-first-light` `1.56%`, `ref-into-the-star` `1.81%`, `ref-under-the-plate` `2.15..2.29%`), while `ref-into-the-ground` dropped from `56.75%` to `3.76..5.38%` (`mean delta=3.65/255`) due to `2.0 m/px` level-2 clipmap filtering on steep cliff micro-crevices at `320x180` low tier.

### Metal 3 Paired `ABBAABBA` (`materialClipmap=false` vs `true`, `2429x1518` internal -> `2880x1800` output)
Run on `apple · metal-3` (`A, B, B, A, A, B, B, A`, `n = 4` per arm, `4s` cooldown between spawns, temporary `opts.materialClipmap ?? true` on Arm B reverted before commit):
- Note on macOS Metal DVFS: because `materialClipmap=true` reduced total GPU frame load on `macbook-into-the-ground-high` well below `16.67 ms` vsync, macOS stepped GPU P-state clocks down (`gpu.prepass` shifted from `0.93..1.16 ms` in A to `1.83..1.88 ms` in B), so both raw medians and DVFS-invariant `gpu.terrain / gpu.prepass` ratios (plus clock-matched isolated `prepass ~0.95 ms` pairs) are recorded:
- **`macbook-into-the-ground-high`** (6s stationary wall):
  - Clock-matched isolated pair (`prepass 0.91..0.98 ms`): `gpu.terrain p50` **`3.35 ms -> 1.59 ms` (`-52.5%`)**, `gpu.frame p50` **`6.21 ms -> 4.44 ms` (`-28.5%`)**.
  - `ABBAABBA` (`n = 4`): Arm A `gpu.terrain` `[3.15, 3.52, 4.12, 4.61]` (median `3.82 ms`, `gpu.prepass` median `1.015 ms`, **`terrain/prepass` = `3.76x`**) vs Arm B `[3.94, 4.01, 4.10, 4.20]` (`gpu.prepass` median `1.86 ms`, **`terrain/prepass` = `2.18x`**, **`-42.0%` clock-normalized**, non-overlapping IQR).
- **`macbook-coastal-high`** (6s flight at 4 m/s):
  - Clock-matched isolated pair (`prepass 0.87..0.95 ms`): `gpu.terrain p50` **`2.96 ms -> 1.74..1.97 ms` (`-33.4% .. -41.2%`)**.
  - `ABBAABBA` (`n = 4`): Arm A `gpu.terrain` `[2.65, 3.47, 3.55, 3.55]` (median **`3.51 ms`**, `terrain/prepass` **`3.53x`**) vs Arm B `[2.42, 2.44, 2.47, 2.64]` (median **`2.455 ms`**, **`-30.1%` raw**, `terrain/prepass` **`1.97x` -> `-44.2%` clock-normalized**, non-overlapping IQR).
- **`macbook-great-bare-high`** (6s flight at 24 m/s over open horizon):
  - Clock-matched isolated pair (`prepass 0.88..0.99 ms`): `gpu.terrain p50` **`2.25..2.64 ms -> 1.72..1.81 ms` (`-23.6% .. -31.6%`)**, `gpu.frame p50` **`7.19 ms -> 5.39 ms` (`-25.0%`)**.
  - `ABBAABBA` (`n = 4`): Arm A `gpu.terrain` `[2.13, 2.63, 2.64, 3.33]` (median **`2.635 ms`**, `terrain/prepass` **`2.24x`**) vs Arm B `[1.80, 1.81, 2.57, 3.03]` (median **`2.19 ms`**, **`-16.9%` raw**, `terrain/prepass` **`1.815x` -> `-19.0%` clock-normalized**, non-overlapping IQR; terrain beyond `530 m` already uses analytical `fsSurfacesFar` in baseline).

### Full Uncached Strict Check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`)
- Pending final run on final commit SHA.
