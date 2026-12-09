# 2026-12-08 — `#794` Terrain `sampleCoarseHeight` 1-tap fast path and GroundCover `vsPrepass` specialization

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/perf-794-prepass-vs-tbdr`
- **Issue:** `Refs #794` (isolated to `terrain/terrain.wgsl`, `groundcover/`, and `vegetation-look/wind.wgsl`; zero overlap with `#983` on `trees/`, cleanly merged with `origin/main` incl. `#960`, `#983`, `#989`, `#990`)

## What changed

1. **Terrain `sampleCoarseHeight` unmorphed 1-tap fast path (`packages/render/src/terrain/terrain.wgsl`):**
   - Added an early return after `s00` in `sampleCoarseHeight` when `u == 0.0 && v == 0.0` (exact coarse grid corners at `(2k, 2m)`), eliminating 2 redundant `textureLoad(heightTex, ...)` + `resolveWaterCorner(...)` evaluations per unmorphed coarse vertex across both `vs` and prepass while adding zero extra `resolveWaterCorner` call sites.
   - *(Note on `COARSE_MESH_MIN_LEVEL`)*: Investigated lowering `COARSE_MESH_MIN_LEVEL` (`3 -> 1` or `2`); although `ref-first-light` improved (`prepass 2.478 -> 2.131 ms`, `terrain 1.307 -> 1.056 ms`) and `4/4` `1920x1080` visual baselines passed (`0.01%–0.24%`), `L2`-only fallback scenes (`src/waterfalls/pass.browser.test.ts:277` `cataract-300m` cliff golden) saw `4.84%–5.08%` diff because `residentIsCoarseFlag` discarded `sampleHeight` sub-texels on `L2`-resident cliffs. Kept `COARSE_MESH_MIN_LEVEL = 3` so `waterfalls` returns to `0.14%` (`PASS`).

2. **GroundCover `vsPrepass` vs `vs` specialization & single-`windAt` reuse (`packages/render/src/groundcover/pass.ts`, `packages/render/src/vegetation-look/wind.wgsl`):**
   - Added `windBladeDisplacementFromSample` in `vegetation-look/wind.wgsl` so `windBladeDisplacement` keeps its signature intact while prepass shaders reuse one `windAt(worldSU, frame.wind)` sample across current- and previous-frame blade displacement.
   - Added `vsPrepass` (`PrepassVOut`: `pos`, `camRelPos`, `nrm`, `prevClip` = 10 scalars across 3 locations, dropping albedo/AO/bloom varyings), moved `windAt` inside `if (lv > 0.0)` / `if (bladeHeight > 0.0)` so pinned blade roots skip noise evaluation, linearized `prevCamRelPos` along the local cylinder tangent `(1.0 - wpH / R)` around `(cosTheta, sinTheta)` instead of calling `sincSafe` twice more, and hoisted `prevClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0)` out of `fsPrepass` into `vsPrepass`.
   - Removed unused previous-frame wind (`prevWind`, second `windBladeDisplacement`, second `sincSafe` pair, and `prevCamRelPos` varying) from lit `vs()`.
   - Added WebGPU regression test in `packages/render/src/groundcover/pass.browser.test.ts` verifying wind-swayed blades render identically (`diff <= 4 px` at `128x72`) under `PrepassPass` `depthCompare: 'equal'` vs lit-only.

## Verification (post-merge `origin/main` incl. `#960`/`#983`/`#989`/`#990`)

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`339` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`91/91` files, `584/584` tests in `3.47 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts src/groundcover/pass.browser.test.ts src/terrain/pass.browser.test.ts src/frame/hifi.browser.test.ts src/vegetation-look/vegetation-look.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`6/6` files, `36/36` tests in `6.44 s`, `waterfalls-128x72.json` `0.14%` diff, Apple Metal 3)
- `pnpm bench --visual --hardware` (`1920x1080`, Apple Metal 3): **`4/4` PASS**
  - `ref-first-light`: `0.08%` (`1703/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` (`238/2073600 px`, `mean Δ=0.04`)
  - `ref-into-the-star`: `0.13%` (`2728/2073600 px`, `mean Δ=0.17`)
  - `ref-long-dusk`: `0.02%` (`498/2073600 px`, `mean Δ=0.01`)

## Real GPU measurements (Apple Metal 3, headless Chrome 159.0.8154.6, `1920x1080`, `quality=high`, full 12-flag stack, 1.5 s/scene, `0` errors)

- **Baseline before edits (`origin/main@8d742fe`):**
  - `ref-first-light`: `gpu.prepass 2.478 ms`, `gpu.terrain 1.307 ms`, `gpu.groundcover 0.543 ms`, `gpu.hifi-sky 0.518 ms`, `tot 10.03 ms`
  - `ref-from-the-ridge`: `gpu.prepass 1.757 ms`, `gpu.terrain 1.534 ms`
  - `ref-into-the-star`: `gpu.prepass 2.858 ms`, `gpu.terrain 1.560 ms`, `gpu.groundcover 0.711 ms`
  - `ref-into-the-ground`: `gpu.prepass 2.073 ms`, `gpu.terrain 1.476 ms`, `gpu.groundcover 0.652 ms`
- **Final post-merge (`origin/main` incl. `#960`/`#983`/`#989` + branch, `task-7946`, `COARSE_MESH_MIN_LEVEL = 3`):**
  - `ref-first-light`: `gpu.prepass 2.530 / 3.903 ms`, `gpu.terrain 1.564 / 2.350 ms`, `gpu.trees 1.049 / 1.752 ms`, `gpu.groundcover 0.550 / 1.000 ms`, `gpu.hifi-sky 0.572 / 0.991 ms` (`+10.4%` thermal clock vs `0.518 ms` baseline; clock-normalized `gpu.groundcover = 0.498 ms`), `gpu.water 0.390 / 0.676 ms`, `tot 8.76 ms` (`errs=0`)
  - `ref-from-the-ridge`: `gpu.prepass 1.734 / 2.578 ms`, `gpu.terrain 2.163 / 3.209 ms`, `gpu.trees 1.275 / 2.209 ms`, `gpu.water 0.529 / 0.617 ms`, `tot 9.32 ms` (`errs=0`)
  - `ref-into-the-star`: `gpu.prepass 3.087 / 3.728 ms`, `gpu.terrain 1.646 / 1.965 ms`, `gpu.trees 1.534 / 1.729 ms`, `gpu.groundcover 0.695 / 0.842 ms`, `gpu.water 0.273 / 0.342 ms`, `tot 9.89 ms` (`errs=0`)
  - `ref-into-the-ground`: `gpu.prepass 2.228 / 2.831 ms`, `gpu.terrain 2.191 / 3.663 ms`, `gpu.trees 1.332 / 2.384 ms`, `gpu.groundcover 0.991 / 1.751 ms`, `gpu.water 0.718 / 1.275 ms`, `tot 10.61 ms` (`errs=0`)

## Left unfinished

- Leaving `#794` open (`Refs #794`); if further terrain vertex reduction is pursued, `COARSE_MESH_MIN_LEVEL` needs a per-selected-level (not `residentLevel`) guard or fine `L2` retention when `L0/L1` tiles are absent, and our deferred `trees/cull.wgsl` parallel `@workgroup_size(256)` `csPrefixSum` patch can follow up separately cleanly on top of `#983`.
