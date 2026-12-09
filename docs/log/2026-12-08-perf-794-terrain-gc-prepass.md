# 2026-12-08 — `#794` Terrain coarse LOD threshold, coarse height 1-tap fast path, and GroundCover `vsPrepass` specialization

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/perf-794-prepass-vs-tbdr`
- **Issue:** `Refs #794` (isolated to `terrain/`, `groundcover/`, and `vegetation-look/wind.wgsl`; zero overlap with `#983` on `trees/`)

## What changed

1. **Terrain coarse 33x33 LOD threshold (`packages/render/src/terrain/pass.ts`):**
   - Lowered `COARSE_MESH_MIN_LEVEL` from `3` to `1` symmetrically across `#prepareDraws` and `parentIsCoarseFlag` / `residentIsCoarseFlag` packing so only near level-0 tiles (`128 m` edge, `2 m` quads) use the `65x65` mesh while levels `1+` (`256 m+` tiles) use the stride-2 `33x33` coarse index buffer in both `terrain.prepass` and `terrain.equal`.
   - Verified `pnpm bench --visual --hardware` (`1920x1080`, Apple Metal 3) passes `4/4` committed baselines at `0.01%–0.24%` pixel diff vs the `2.5%` threshold.

2. **Terrain `sampleCoarseHeight` unmorphed 1-tap fast path (`packages/render/src/terrain/terrain.wgsl`):**
   - Added an early return after `s00` in `sampleCoarseHeight` when `u == 0.0 && v == 0.0` (exact coarse grid corners at `(2k, 2m)`), eliminating 2 redundant `textureLoad(heightTex, ...)` + `resolveWaterCorner(...)` evaluations per unmorphed coarse vertex across both `vs` and prepass while adding zero extra `resolveWaterCorner` call sites.

3. **GroundCover `vsPrepass` vs `vs` specialization & single-`windAt` reuse (`packages/render/src/groundcover/pass.ts`, `packages/render/src/vegetation-look/wind.wgsl`):**
   - Added `windBladeDisplacementFromSample` in `vegetation-look/wind.wgsl` so `windBladeDisplacement` keeps its signature intact while prepass shaders reuse one `windAt(worldSU, frame.wind)` sample across current- and previous-frame blade displacement.
   - Added `vsPrepass` (`PrepassVOut`: `pos`, `camRelPos`, `nrm`, `prevClip` = 10 scalars across 3 locations, dropping albedo/AO/bloom varyings), moved `windAt` inside `if (lv > 0.0)` / `if (bladeHeight > 0.0)` so pinned blade roots skip noise evaluation, linearized `prevCamRelPos` along the local cylinder tangent `(1.0 - wpH / R)` around `(cosTheta, sinTheta)` instead of calling `sincSafe` twice more, and hoisted `prevClip = frame.prevViewProj * vec4<f32>(prevCamRelPos, 1.0)` out of `fsPrepass` into `vsPrepass`.
   - Removed unused previous-frame wind (`prevWind`, second `windBladeDisplacement`, second `sincSafe` pair, and `prevCamRelPos` varying) from lit `vs()`.
   - Added WebGPU regression test in `packages/render/src/groundcover/pass.browser.test.ts` verifying pixel-identical wind-swayed blade rendering under `PrepassPass` `depthCompare: 'equal'` vs lit-only (`diff <= 4 px` at `128x72`).

## Verification (final post-merge `origin/main@3e2796f`)

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint`: PASS (`25` packages, `0` errors; `@arcward/render` `338` files checked)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`90/90` files, `562/562` tests in `2.63 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts src/terrain/pass.browser.test.ts src/frame/hifi.browser.test.ts src/vegetation-look/vegetation-look.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`5/5` files, `31/31` tests in `6.27 s`, Apple Metal 3)
- `pnpm bench --visual --hardware` (`1920x1080`, Apple Metal 3): **`4/4` PASS**
  - `ref-first-light`: `0.08%` (`1703/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` (`238/2073600 px`, `mean Δ=0.04`)
  - `ref-into-the-star`: `0.24%` (`4946/2073600 px`, `mean Δ=0.21`)
  - `ref-long-dusk`: `0.03%` (`666/2073600 px`, `mean Δ=0.02`)

## Real GPU measurements (Apple Metal 3, headless Chrome 159.0.8154.6, `1920x1080`, `quality=high`, full 12-flag stack, 1.5 s/scene, `0` errors)

- **Baseline before edits (`origin/main@8d742fe`):**
  - `ref-first-light`: `gpu.prepass 2.478 ms`, `gpu.terrain 1.307 ms`, `gpu.groundcover 0.543 ms`, `gpu.hifi-sky 0.518 ms`, `tot 10.03 ms`
  - `ref-from-the-ridge`: `gpu.prepass 1.757 ms`, `gpu.terrain 1.534 ms`
  - `ref-into-the-star`: `gpu.prepass 2.858 ms`, `gpu.terrain 1.560 ms`, `gpu.groundcover 0.711 ms`
  - `ref-into-the-ground`: `gpu.prepass 2.073 ms`, `gpu.terrain 1.476 ms`, `gpu.groundcover 0.652 ms`
- **Isolated `COARSE_MESH_MIN_LEVEL = 1` + `sampleCoarseHeight` early return (pre-`3e2796f` merge, matched `sky=0.509` vs `0.518 ms` GPU clock on `ref-first-light`):**
  - `ref-first-light`: `gpu.prepass 2.478 -> 2.131 ms` (`-0.347 ms`, `-14.0%`), `gpu.terrain 1.307 -> 1.056 ms` (`-0.251 ms`, `-19.2%`), `tot 10.03 -> 9.79 ms`
- **Final post-merge (`origin/main@3e2796f` + branch, includes `#958`/`#942`/`#948`):**
  - `ref-first-light`: `gpu.prepass 1.826 / 3.882 ms`, `gpu.terrain 0.925 / 1.922 ms` (`-29.2%`), `gpu.groundcover 0.428 / 0.983 ms`, `gpu.water 0.301 / 0.683 ms`, `tot 6.39 ms` (`-36.3%`, `errs=0`)
  - `ref-from-the-ridge`: `gpu.prepass 1.854 / 2.550 ms`, `gpu.terrain 2.313 / 3.181 ms`, `gpu.water 0.729 / 0.938 ms`, `tot 11.33 ms` (`errs=0`)
  - `ref-into-the-star`: `gpu.prepass 2.922 / 3.943 ms`, `gpu.terrain 1.433 / 1.654 ms`, `gpu.groundcover 0.702 / 0.866 ms`, `gpu.water 0.278 / 0.319 ms`, `tot 9.54 ms` (`errs=0`)
  - `ref-into-the-ground`: `gpu.prepass 1.983 / 2.902 ms`, `gpu.terrain 2.024 / 3.405 ms`, `gpu.groundcover 0.933 / 1.714 ms`, `gpu.water 0.712 / 1.143 ms`, `tot 10.01 ms` (`errs=0`)

## Left unfinished

- Leaving `#794` open (`Refs #794`); once external `#983` (`trees/`) lands, the deferred `trees/cull.wgsl` parallel `@workgroup_size(256)` `csPrefixSum` patch can follow up separately.
