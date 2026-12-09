# 2026-12-09 — Fix #1216: WorldMarkingsPass TAA dynres alignment, camera-invariant weathering & Shadow/Ambient grounding

**Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #1216
**Branch:** `antigravity/fix-1216-world-markings-dynres-lighting`

## What changed

1. **`packages/render/src/world-markings/decal.wgsl`:**
   - **TAA dynamic-resolution unprojection:** Replaced `frame.viewport.zw` (output resolution) with `invInternal = 1.0 / vec2<f32>(max(dims, vec2<i32>(1, 1)))` from `textureDimensions(depthTex, 0)` across `pixelToNdc`, `reconstructDepthNormal`, and `screenUv` so decals stay locked to exact scene geometry at any TAA dynamic resolution scale.
   - **Camera-invariant weathering grain:** Replaced camera-relative `d.centerRadius.xyz` hashing in `seedShift` with camera-invariant decal orientation/tile/radius attributes (`d.normalWeather.xyz`, `d.tangentDepth.xyz`, `d.bitangentTile.w`, `d.centerRadius.w`, `d.tangentDepth.w`), eliminating weathering shimmer while walking.
   - **Cast-shadow & GTAO grounding:** Wired `shadowAt(posCam, surfN)` (short-circuited when `ndotl <= 0` or `sunVis <= 0.001`) into direct sunlight and `ambientAt(screenUv, 1.0, linearDepthFromReversedZ(depth))` strictly into indirect ambient light (matching `ambient-at.wgsl`).
2. **`packages/render/src/world-markings/pass.ts`:**
   - Composed `WORLD_MARKINGS_SHADER_WGSL` with `shadowAtWgsl(1)` and `ambientSampleWgsl(AMBIENT_BIND_GROUP)`.
   - Acquired `ShadowResources.acquire(device)` (`@group(1)`) and `AmbientResources.acquire(device)` (`@group(2)`) in `init()`, bound them in `encode()`, and released both cleanly on OOM rollback, stale-init-token early exit, and `destroy()`.
3. **Regression tests (`pass.test.ts` + `pass.browser.test.ts`):**
   - Added Node static/lifecycle guards for `textureDimensions(depthTex, 0)`, camera-invariant `seedShift`, `@group(0/1/2)` binding, and OOM release of `ShadowResources`/`AmbientResources`.
   - Added Chromium WebGPU regression tests for `2×` output viewport vs internal depth (TAA dynamic resolution), live `ShadowResources` cast-shadow attenuation, and live `AmbientResources` GTAO indirect ambient darkening.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render`: `typecheck`, `lint` (`361` files, `0` issues) PASS
- `@arcward/render` Node `src/world-markings/`: **2/2 files, 8/8 tests PASS**
- `@arcward/render` Chromium WebGPU `src/world-markings/pass.browser.test.ts`: **1/1 file, 2/2 tests PASS** (real Apple Metal 3 GPU timestamps, `64` visible decals: `1280×720 hifi` **`0.067 ms` p50**, `1920×1080 hifi` **`0.099 ms` p50**, `0` WebGPU validation errors)
- `node tools/bench/visual/cli.ts --hardware` (Apple Metal 3): **4/4 PASS**.
