# 2026-12-08 fix-284-item3-shading (issue #284 item 3)

Tool: Antigravity (`[antigravity hydrogen-l-tf-xhigh]`). Branch `antigravity/fix-284-item3-shading` from `origin/main` (`8cfc3ed`).

## Goal

Address `#284` item 3 (`orbital-ground` / `great-ground` / `bishop-ground` flat washed-out sand with weak shading, hard-edged green horizon band, and unblended distant material transitions) cleanly within M1 (`packages/render/src/terrain/**`), while keeping `gpu.terrain` well under the `4.0 ms` budget, preserving `#284` item 2 flat ocean / coastal bleed fixes, keeping `atmos-seam-128x72.json` untouched (`0.00%`), and clearly separating M1 fixes from M1.5 work (`#161`, `#152`, `#155`, `docs/design/33`, `34`).

## Root Cause Diagnosis

1. **Flat washed-out sand & weak slope contrast (`terrain.wgsl`, `sand.json`, `tonemap.ts`):**
   - `sand.json` defines high linear reflectance (`[0.55, 0.45, 0.30]`, roughness `0.90`). With `terrain.wgsl`'s `albedo * sunCol * (ndotl * sunVis * 2.2) + albedo * hemi`, sunlit low-slope dunes saturated the shoulder of Narkowicz `aces` (`exposure = 1`), compressing gentle slope differences into uniform cream.
   - `terrain.wgsl` shaded fragments using vertex-interpolated `in.worldNormal` (only `vs` sampled `slopeTex`), smoothing away ridge crests and fine undulations, and uniform upward sky fill (`skyFill`) washed out shallow shadow slopes.
2. **Hard-edged green horizon band & lack of distant material blending (`cache.ts`, `terrain.wgsl`):**
   - `worldgen/src/terrain/layers.ts` emits discrete per-vertex material IDs (`sand` up to `18 m`, jumping straight to saturated `grass` `[0.10, 0.28, 0.06]` above `18 m`).
   - `cache.ts` baked each dry texel directly to its discrete palette RGB without transition feathering, and `terrain.wgsl` sampled a single `textureSampleLevel(materialTex, linearSampler, matUv, layer, 0.0)` with zero screen-space footprint filtering and without blending `material` or `slope` toward `parentLayer` across CDLOD morphs. On grazing horizon hills (`level 3..6`), a 1-texel boundary collapsed vertically to ~1–2 screen pixels.

## Changes (strictly inside `packages/render/src/terrain/**`)

1. **Edge-consistent dry-material transition feathering & 5-texel coastal padding (`cache.ts`, `cache.test.ts`):**
   - Added fast allocation-free `blendMixedDryMaterials` (4 separable `[1, 2, 1]/4` horizontal + vertical passes) in `bakeTerrainLayer` when a tile contains `>= 2` distinct non-water materials (`sand <-> grass`, `grass <-> rock`, `rock <-> snow`), running strictly before Item 2's coastal dilation.
   - Extended `COAST_DILATION_RADIUS` to `5` (and boundary fallback scan to `4` texels) so coarse stride-2 meshes plus the `2`-texel anisotropic footprint filter remain strictly clear of undilated water texels.
   - Uniform tiles (`hasMixedDry = false`) and Item 2's `water` / pure coastal `rock` fast paths stay untouched (`0 ns` extra work); shared border texels only average along shared edges (leaving corners invariant), guaranteeing bit-for-bit edge consistency across neighboring tiles.
2. **Per-pixel slopes, symmetric footprint filtering, dry morph isolation & quality tiers (`pass.ts`, `terrain.wgsl`):**
   - Exposed `slopeTex` (`binding 4`) to `FRAGMENT` in `pass.ts`, expanded `TerrainParams` to `48` bytes with `detail: vec4<f32>` (`1.0` on `'high'`, `0.5` 1-band macro on `'low'`, `0.0` off via `detail: false`), and repurposed unused `.w` slots in `TileInstance` (`64` bytes unchanged) for `4096 m` periodic `detailOriginS`/`detailOriginU`.
   - Moved `slopeTex` evaluation into `fs` (`sampleSlope` per pixel, morph-blended with `parentLayer` alongside `sampleMatFootprint` and flattened smoothly on `shoreWater`). Added `pIsWater` isolation so dry child tiles morphing toward an all-water parent keep their dry color/slope while `waterState` drives water shading.
   - Added `sampleMatFootprint` using uniform-control-flow `dpdx`/`dpdy` on `matUv` (`maxSpan = 2/65`, symmetric edge-distance clamping `min(uv - minUv, maxUv - uv)`, and `excludeWater` tap rejection above `0.05 m`) so grazing horizon boundaries smooth cleanly without water bleed or shared-border seams.
   - Added floating-origin-exact periodic `4096 m` value noise (`periodicNoiseGrad`, fading out completely by `240 m` so distant horizon & `atmos-seam` at `h = 320 m` stay untouched): `'high'` runs 3 bands (`nMid`, `nMacro`, `nMicro`) + `2 m` sand wind ripples, `'low'` runs 1 lightweight `nMacro` band (`~70%` less noise ALU), and `detail: false` disables noise completely.
   - Added high-luma highlight trim (`brightTrim`, keeping `grass`/`rock`/`water` at `1.0` and bringing bright `sand`/`snow` inside ACES contrast headroom), `distM > 500 m` horizon chroma calming (`<= 0.22`), and `ndotl`-modulated sky-fill occlusion (`skyOcc = 0.50 + 0.50 * ndotl`).
3. **Tests & golden (`cache.test.ts`, `pass.browser.test.ts`, `__golden__/terrain-128x72.json`):**
   - Updated coastal padding test (`5`-texel radius `27..31` rock, `26` water) and added unit tests for monotonic dry boundary feathering and bit-exact shared edge matching across adjacent mixed-dry tiles in `cache.test.ts`.
   - Added WebGPU regression tests in `pass.browser.test.ts` verifying close-up flat sand micro-detail (`high` > `low` > `detail: false`), smooth intermediate olive-scrub transitions across a `level 4` horizon ridge, grazing-angle `level 3` coast zero-bleed, symmetric filtered shared edges (`uniform sand` vs `mixed sand/grass`), and dry `+10 m` child morphing toward an all-water `-20 m` parent.
   - Kept regenerated `packages/render/src/terrain/__golden__/terrain-128x72.json` (`8/9216` = `0.09%` diff after round-1 quality tier fix) and kept `atmos-seam-128x72.json` unmodified at `0.00%` diff.

## Remaining M1.5 Scope (`docs/design/33`, `34`, `#161`, `#152`, `#155`)

- Scanned 1K/2K CC0 surface height/normal/roughness maps, triplanar cliffs, multi-layer height-based blending by slope/moisture/province palette, strata bands, and distance fade to layer average remain in `#161` (`render-surface-materials`, Wave 7).
- Marched terrain self-shadowing, GTAO (`order 160`), and histogram auto-exposure remain in M1.5 (`#152`, `render-shadows`, `render-ambient`, `render-post`).

## Measurements

### Headed Real-GPU (`1920x1080`, `apple · metal-3`, both `'high'` and `'low'` tiers)

Measured after final Copilot round-1 fixes (`demos/m1-stand-on-the-ring/` restored uncommitted):

| Tier / Scene | Metric | `8cfc3ed` p95 | After (`fix-284-item3` final) p50 / **p95** / p99 / max | Budget |
| :--- | :--- | --- | --- | --- |
| `'low'` (`terrain.html`, `2m <-> 50km`, `8s`) | `gpu.terrain` | — | `0.452` / **`0.612`** / `0.741` / `0.917 ms` (`n=2045`) | `4.0 ms` (**PASS**) |
| `'low'` (`terrain.html`, `2m <-> 50km`, `8s`) | `render.frame` | — | `0.100` / **`0.165`** / `0.625` / `3.020 ms` (`n=8181`) | `2.0 ms` (**PASS**) |
| `'high'` `great-noon-walk` | `gpu.terrain` | `1.64 ms` | `1.78` / **`2.17`** / `2.26` / `2.39 ms` (`n=1783`) | `4.0 ms` (**PASS**) |
| `'high'` `great-dusk-climb` | `gpu.terrain` | `1.89 ms` | `1.44` / **`2.77`** / `2.78` / `2.78 ms` (`n=988`) | `4.0 ms` (**PASS**) |
| `'high'` `orbital-sunset-pan` | `gpu.terrain` | `1.99 ms` | `1.57` / **`2.76`** / `2.79` / `2.82 ms` (`n=658`) | `4.0 ms` (**PASS**) |
| `'high'` `small-ring-arch` | `gpu.terrain` | `1.62 ms` | `0.24` / **`2.03`** / `2.03` / `2.03 ms` (`n=958`) | `4.0 ms` (**PASS**) |

Visually inspected all 5 `1920x1080` `'high'` ground screenshots (`great-ground.png`, `orbital-ground.png`, `bishop-ground.png`, `small-ground.png`, `tuned-ground.png`) plus `'low'` `terrain-2m.png`: golden sculpted dune ripples and warm/cool slope contrast in `bishop-ground` and `great-ground`, mirror-flat ocean water preserved, smooth sandy transitions around `small-ground` and `bishop-ground` distant shores, and clean `low` 1-band macro variation.

### Headless & Repo Checks

- `pnpm --filter @arcward/render test`: `27/27` files, `123/123` tests PASS (`terrain-128x72.json` `8/9216` = `0.09%`, `atmos-seam-128x72.json` `0.00%`, `great-ring seam vs far` `23/9216` = `0.25%`, `terrain render CPU` software WebGPU `0.287 ms` total / `0.268 ms` pass).
- `pnpm check` (full workspace): `6/6` Turbo tasks PASS.
