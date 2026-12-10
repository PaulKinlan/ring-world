# 2026-12-10 — P0 Fix: OverviewSkirtPass Floating Above Valleys, Lakes & Trees (`packages/render/src/horizon-skirt/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/fix-p0-horizon-skirt-valley-occlusion`
- **Scope:** Strictly `packages/render/src/horizon-skirt/**` + this log file (zero edits to `packages/core`, `packages/render/src/index.ts`, `TerrainPass`, `PrepassPass`, or any other pass).

## Root Cause

`OverviewSkirtPass` (`?flags=overview-skirt`, default-on on bare `/`) draws an exponential polar mesh starting at `SKIRT_INNER_MIN_M = 256 m` using coarse multi-km `overviewHeights` texels (`7.4 km × 4.1 km/texel` on Small rings, up to `58,600 km/texel` on Great rings) with only `biasM = 18 + min(r, 24000) * 0.008` downward offset (`~20 m` at `r = 256 m`). In any valley, lake, or basin whose real elevation sits below the enclosing coarse overview texel average (`50–250+ m` below on `delvor-furraszen` `ba-bil`), the skirt floated in mid-air above resident CDLOD terrain, lakes, and foreground trees and won the reversed-Z `depthCompare: 'greater'` depth test in `PrepassPass` and `encode()` — producing a giant flat olive-green plane with a sharp `256 m` circular hole directly beneath the camera and treetops poking through it.

## Fix

1. **Terrain-Aware Inner Radius & Near-Field Floor Clamp (`geometry.ts`, `skirt.wgsl`, `pass.ts`):**
   - Added optional `SkirtTerrainOcclusion` (`innerMinM`, `nearFloorH`, `nearReleaseM`) to `packSkirtUniforms(...)`, packing the near-field clamp into the existing unused `SkirtUniforms.band.yzw` lanes (`0` extra uniform bytes; standalone passes without `TerrainPass` stay 100% unchanged).
   - Added zero-allocation `sampleTerrainOcclusionInto(...)` in `OverviewSkirtPass` inspecting `TerrainPass` on `ctx.passes` (`stats.selectedTiles`, `stats.drawnTiles`, `sampleResidentHeight(...)` across underfoot + 5 forward-cone rings `[500, 1500, 4000, 8000, 14000] m × 3 yaw rays`):
     - When `TerrainPass` has complete frustum coverage (`drawnTiles >= selectedTiles`), pushes `innerMinM` out to `max(4,000 m, farthestCompleteRingM)` (clamped `<= 0.5 * outerM` for compact O'Neill cylinders) and clamps `finalH <= min(minSampledH - 150 m, min(0, minSampledH) - 250 m)` across `r <= nearReleaseM` (`>= 24 km`, clamped `<= 0.65 * outerM`).
     - When `TerrainPass` is mid-stream after teleport / ring switch (`drawnTiles < selectedTiles`), pulls `innerMinM` to `max(256 m, farthestCompleteRingM * 0.85)` and clamps `finalH <= min(minSampledH - 120 m, min(0, minSampledH) - 150 m)` so unstreamed gaps still fill smoothly underneath resident tiles without ever floating above `0 m` lakes/valleys or trees even when high-ridge tiles stream in before valley tiles.
   - In `skirt.wgsl`, smoothly releases the near-field clamp back to true overview relief across `smoothstep(rRelease, max(rRelease * 1.25, rRelease + 1.0), r)` (`lo < hi` strictly ordered) so the distant `30..280 km` curved horizon & ocean reflections remain seamless.
   - Refreshes terrain occlusion bounds inside `prepass()` Phase (d) only when `TerrainPass.prepass()` changed coverage since `preparePrepass()` (zero extra `writeBuffer` calls in steady state).
   - Standardized both coalesced and standalone `encode()` render passes onto 5-arg `applySharedColorViewport(...)` inside nested `try / finally` view cleanup.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/horizon-skirt/`: **5 files, 0 issues**
- `tsc --noEmit` (`@arcward/render`): **0 errors**
- `@arcward/render` Node Vitest (`src/horizon-skirt/`, `src/sky/lifecycle.test.ts`, `src/prepass/pass.test.ts`): **4/4 files, 29/29 PASS (`909 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated` `src/horizon-skirt/pass.browser.test.ts` + `src/terrain/oneill-native.browser.test.ts`): **2/2 files, 6/6 PASS (`3.00 s`, `encodeMs = 0.007 ms`, `0` GPU validation errors)**:
  - Verified `+260 m` coarse olive-green overview skirt NEVER occludes a `0 m` valley lake/forest at `h = 208 m` (`pitch = -0.18`), while distant horizon at `h = 2,500 m` beyond CDLOD coverage still renders seamlessly.
