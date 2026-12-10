# 2026-12-10 — Core Trees Render Pass M2/M3/M6 Polish (`packages/render/src/trees/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-trees-polish`
- **Scope:** Strictly `packages/render/src/trees/{lighting.ts,cull.wgsl,bands.ts,residency.ts,pass.ts,bands.test.ts,residency.test.ts,lifecycle.test.ts,pass.browser.test.ts}` + this session log (zero edits to `packages/core`, `packages/render/src/index.ts`, any other render pass, or `pnpm-lock.yaml`).

## What changed
1. **Prevent `shader-f16` overflow (`+Inf -> NaN`) and harden `treeHdrClamp` (`lighting.ts`):**
   - Sanitized `frame.sunDir.w` and `frame.sunColor.rgb` against `NaN`/`< 0`/`+Inf` in `shadeTreeLit`, and pre-clamped the `f16` copy `sunColH = tvec3(min(sunCol, vec3<f32>(16.0)))` so `sunColH * sunColH` (`<= 256`) never overflows `f16` (`65504`) into `+Inf` on Apple Metal 3.
   - Made `treeHdrClamp(rgb)` strictly `NaN`- and `+Inf`-safe (`select(0.0, rgb.c, rgb.c == rgb.c)`, bounded to `[0.0, 1e20]` before hue-preserving `3.2 / max(peak, 3.2)` scaling), preserving exact hue ratios even under extreme `[1e6, 1e5, 1e3]` star radiance while remaining bit-identical on `[0, 3.2]`.
2. **Exact `0`-byte `reducedMotion` freeze under strong live `frame.wind` (`cull.wgsl`, `pass.ts`):**
   - Packed `sharedWindOn = this.#reducedMotion ? 0 : 1` into the reserved `treeParams.windOrigin.z` slot (`#treeParamsData[6]`) so `windStrength = 0` with `reducedMotion = false` preserves shared `frame.wind` (`#535`), while `reducedMotion = true` gates BOTH local sway (`treeParams.wind.y == 0`) AND shared `windOffset` (`treeParams.windOrigin.z > 0.5`) across `cull.wgsl`, `TREE_MESH_WIND_HOOKED`, and `TREE_IMP_WIND_HOOKED`.
3. **Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands`) glass-bay exclusion (`residency.ts`, `pass.ts`):**
   - Exported zero-allocation `treeOneillBandPairCount(ring)` (using module-level `DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const`) and multi-tile wrap-safe `isTreePosInOneillWindow(ring, pos)` (`pos.ts0 * TILE_BASE_M + pos.s` + `floorMod`).
   - Wired `treeOneillBandPairCount(ring)` into `selectPlantTilesInto`, `selectPlantTilesTs`, and `TreePass.#syncOneillWindowFilter`.
4. **Mid/high-altitude tree canopy LOD stability (`bands.ts`, `pass.ts`):**
   - Exported pure `advanceSmoothedAglM(prevAglM, hasPrev, rawAglM)` with asymmetric hysteresis (`AGL_ASCEND_SNAP_M = 250`, `AGL_DESCEND_SNAP_M = 600`, `AGL_ASCEND_ALPHA = 0.22`, `AGL_DESCEND_ALPHA = 0.08`) so crossing ridges, valleys, or lakes never collapses aerial tree LOD bands in a single frame while upward jumps into flight immediately unlock the 5.2 km forest skirt.
   - Retained airborne AGL continuity in `TreePass.#prepareCull` when `#hasNearbyGround` momentarily drops on non-walk views or above `FLY_ALTITUDE_START_M`.
5. **Safe numeric WebGPU bitflags & tracked async pipelines (`pass.ts`):**
   - Replaced bare `GPUShaderStage.*` / `GPUBufferUsage.*` globals in `TreePass` with safe numeric bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`).
   - Exposed `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` on `TreePass`, tracking in-flight `init()` compilation and resetting cleanly on settle or `destroy()`.

## Verification
- `./node_modules/.bin/biome check packages/render/src/trees/`: **23 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/trees/` + `src/frame/passes.test.ts`): **8/8 files, 56/56 PASS**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/trees/pass.browser.test.ts`): **1/1 file, 12/12 PASS (`1.48 s`, `warm encode CPU max=0.090 ms` vs `3 ms` budget, `0` GPU validation errors, `usingF16 === true`, `waitForPendingPipelines() -> 0`, `0`-byte `reducedMotion` freeze under `20 m/s` live `frame.wind`, finite hue-preserved `1e6` HDR crowns, defaulted `oneill-banded-v1` glass-bay exclusion + land-strip render)**.
