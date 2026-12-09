# Log: Phase 2 Bare-`/` `TerrainPass` Apple Metal 3 Optimization (`Refs #736`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-post`)
- **Date:** 2026-12-09
- **Refs:** `#736`
- **Branch:** `antigravity/perf-736-render-terrain-phase2-metal3`

## Scope

Modified strictly inside `packages/render/src/terrain/`:
- `packages/render/src/terrain/terrain.wgsl`
- `packages/render/src/terrain/pass.ts`
- `packages/render/src/terrain/pass-lifecycle.test.ts`
- `docs/log/2026-12-09-perf-736-render-terrain-phase2-metal3.md`

Left `packages/render/src/terrain/synthetic*`, `terrain-material.wgsl`, `cache.ts`, `select.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, and `.github/workflows` untouched.

## What Changed & Why

1. **Dedicated Far-Field Surfaces Pipeline (`terrain.surfaces.far` / `terrain.surfaces.far.equal` via `evaluateTerrainSurfaceFar` & `fsSurfacesFar`, `packages/render/src/terrain/pass.ts`)**
   - Partitioned `#prepareDraws` into 3 distance bands per mesh tier (`nearPrepass < 226 m`, `midColor 226..530 m`, `farColor >= 530 m`), keeping `[near + mid]` contiguous for near-color `fs` (`terrain.surfaces(.equal)`) and `[mid + far]` contiguous for `terrain.prepass.far` (and keeping M1 `terrain(.equal)` unified per `#1632`).
   - Added `evaluateTerrainSurfaceFar(...)` and `fsSurfacesFar` for `>= 530 m` tiles (beyond fine `220 m`, triplanar `260 m`, macro `520 m`, and GTAO `240 m` cutoffs): compiles out all `@group(3)` surface `textureSampleGrad` fetches, triplanar loops, `dpdx/dpdy(surfDetailPos)`, `ambientAt`, and `detailQuality` (`periodicNoiseGrad`) while preserving `surfaceLayerWeights`, `surfaceSnowFactor`, `surfaceStrataTint`, and `gMid/gFar` analytical rock weathering verbatim.
2. **Eliminated Dead M1 Procedural Detail from `fs` (`terrain.surfaces` / `terrain.surfaces.equal`, `packages/render/src/terrain/pass.ts`)**
   - Switched `fs` from runtime `select(terrain.detail.x, 0.0, surfaceMat.flags.x > 0.0)` to constant `let detailQuality = 0.0;` (since `fs` is only selected when `surfacesEnabled === true` and `packSurfaceUniforms` always sets `flags.x = 1.0`), eliminating the 3-band `periodicNoiseGrad` + sand-ripple dead code from `fs` VGPR pressure; also moved `screenUv` inside `if (distM < 240.0)` in `TERRAIN_LIT_COLOR_HOOKED`.
3. **Axis-Selective `sampleMatFootprint` & Shader Trims (`packages/render/src/terrain/terrain.wgsl`)**
   - Guarded X and Y footprint filter taps independently on `dot(dx, dx) > FOOTPRINT_MIN_SQ` / `dot(dy, dy) > FOOTPRINT_MIN_SQ`, folding any sub-texel axis into `c0` (`5 -> 3` texture taps on foreshortened grazing horizon views).
   - Tightened parent morph fetches from `morph > 0.0` to `morph > 0.002` (`< 1 LSB` `rgba8unorm` threshold), added a `dot(wDiffRgb, wDiffRgb) < 0.0064 || mat.a < 0.78` short-circuit inside `suppressFrac > 0.0 && waterClearanceM < 12.0`, and replaced `pow(..., 6.0)` with multiplies in distant grazing sky reflection.
   - Reverted an experimental `fsPrepass` `shoreWater >= 0.9999` early-out after `pnpm bench` showed `+11.8%` `gpu.prepass` divergence (`0.72 -> 0.81 ms`) on `great-noon-walk`.
4. **Tests (`packages/render/src/terrain/pass-lifecycle.test.ts`)**
   - Added unit/contract verification for `terrain.surfaces.equal` vs `terrain.surfaces.far.equal` draw partitioning, `let detailQuality = 0.0;` in `fs` & `fsSurfacesFar`, `dxSq`/`dySq` footprint guards, and zero `evaluateTerrainSurfaceGrad`/`ambientAt`/`dpdx(surfDetailPos)` in `fsSurfacesFar`.

## Real Apple Metal 3 Measurements & Visual Parity

Measured on headless Chromium (`Chrome 159.0.8154.6`, `apple · metal-3`, `timestamps=true`):

- **Sustained Metal 3 Timestamp Probe (`probe-terrain-p2.mjs`, `--disable-gpu-vsync --disable-frame-rate-limit --enable-dawn-features=disable_timestamp_query_quantization`, `100` frames):**
  - `1080p-surfaces-close` (`gpu.terrain` p50): `2.117 ms` (`origin/main`, wall `1.960 ms`) -> **`1.111 ms`** (pass 1, wall `1.809 ms`, `-7.7%` wall) / **`1.238 ms`** (pass 2).
  - `1080p-surfaces-horizon` (`gpu.terrain` p50): `1.128 ms` (`origin/main`, wall `1.847 ms`) -> **`1.104..1.119 ms`** (wall `1.672..1.819 ms`).
  - `1440p-surfaces-horizon` (`gpu.terrain` p50): `1.690 ms` / p95 `1.744 ms` (`origin/main`, wall `2.703 ms`) -> **`1.564 ms`** / p95 **`1.619 ms`** (pass 2, **`-7.5%` / `-7.2%`**; pass 1 `1.690 / 1.703 ms`, wall `2.651 ms`).
- **Golden & Hardware Visual Parity:**
  - `pass.browser.test.ts`: `terrain golden: 0 of 9216 pixels differ`; `great-ring seam vs far: 11 of 9216 pixels differ`.
  - `pnpm bench --visual --hardware` (`1920x1080`): `ref-from-the-ridge` **PASS** (`0.65%`, `13517/2073600 px`, mean Δ `0.42`), `ref-high-day` **PASS** (`1.02%`, `21195/2073600 px`, mean Δ `1.88`), `ref-into-the-star` **PASS** (`0.01%`, `241/2073600 px`, mean Δ `0.01`). *(Pre-existing `#1615` `ref-into-the-ground` vs `#1447` baseline: `3.12%` vs `origin/main`'s `3.23%`.)*

## Verification Summary (After Final Edits)

- `pnpm exec biome check packages/render/src/terrain/`: PASS (`44` files, `0` fixes).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: PASS (`12/12` files, `88/88` tests).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/ocean-seam.browser.test.ts src/terrain/queue.browser.test.ts src/terrain/materials/materials.browser.test.ts`: PASS (`6/6` files, `27/27` tests on Metal 3 prior to the 4-line `pass-lifecycle.test.ts` `fsBody` test addition).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`831ms`).
