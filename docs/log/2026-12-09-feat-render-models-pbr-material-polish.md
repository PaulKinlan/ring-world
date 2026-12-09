# 2026-12-09 — 3D Craft & Landmark PBR Material Realism Polish (`packages/render/src/models/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
**Branch:** `antigravity/feat-render-models-pbr-material-polish`
**Task:** `#3169` — 3D Craft & Landmark PBR Material Realism Polish (`packages/render/src/models/**`, zero extra passes/textures, preserving 100% of `#2459`'s Metal 3 specializations)

## What Was Changed (4 files strictly inside `packages/render/src/models/` + log)

1. **`packages/render/src/models/material/material.wgsl.ts`:**
   - **Metallic & Trim Sheen:** Added directional brushed-metal & anodized-trim micro-roughness variation (`vec3(p.x * 22.0, p.y * 4.5, p.z * 22.0)`, single noise evaluation strictly for roles `metal = 3u` / `trim = 4u`), metallic luster contrast, and bevel edge roughness polish (`mix(rough, 0.36, edge * 0.65)`) on `trim`.
   - **Weathered Carved Stone & Patina:** Added procedural high-frequency rock-grain (`p * 18.0`), carved horizontal bedding strata, and upward-facing patina/moss-dust accumulation (`stonePatina`, driven by `upFacing`, `amount`, and baked `ao`) strictly on `stone = 5u` with zero texture fetches.
   - **Micro-Cavity AO Contrast:** Added `mmCavityAo(ao, edge)` non-linear cavity deepening curve plus subtle crevice albedo self-shadowing (`mix(1.0, 0.80, cavity * cavity)`) so small bolts, intake vents, and carved glyph inlays pop cleanly at both `1080p` and `1440p`.
2. **`packages/render/src/models/model.wgsl.ts`:**
   - Preserved 100% of `#2459`'s Metal 3 performance optimizations (`MM_HAS_*` pipeline specializations, `mmFbmBand`, `modelSurfaceMacro`/`modelRoughnessMacro` distant paths, `MODEL_SPEC_MAX_DIST2`, and custom `MODEL_SURFACE_WGSL` decoupling via `modelRoleId`).
   - Added analytical distant mirrors of trim edge polish, stone upward patina, and `mmCavityAo` in `modelSurfaceMacro` & `modelRoughnessMacro` (zero noise calls past `100 m`, seamless transition).
   - **Analytic Horizon Sky-Bounce IBL & Dual-Lobe Specular (`modelLit()`):** Added zero-fetch horizon-to-zenith environment reflection (`envCol`, `horizonGlow`) weighted by Schlick Fresnel (`fresnel5`) so shaded `metal` & `trim` reflect the Ringworld sky and warm horizon instead of turning black in shade, plus a crisp dual-lobe direct specular (`primaryLobe + broadLobe`) attenuated by `specCavity`.
   - **Luminous Glass & Canopy Fresnel (`roleId == 7u`):** Added Schlick Fresnel sky reflection (`glassRefl`), tinted core depth, sunlit rim scatter (`dayScatter`), and restrained twilight/night beacon readability (`nightBeacon`) that dims gracefully at night while keeping portals, obelisk lenses, waystation beacons, and craft canopies legible.
3. **`packages/render/src/models/model.wgsl.test.ts` & `packages/render/src/models/pass.browser.test.ts`:**
   - Added Node WGSL invariant test covering all 4 PBR upgrades & custom `MODEL_SURFACE_WGSL` decoupling.
   - Added real Apple Metal 3 WebGPU browser tests verifying shaded-metal sky-bounce, glass midday Fresnel vs graceful night beacon dimming, stone micro-cavity AO contrast, mixed-role Prepass `depthCompare: 'equal'` parity, and `1080p`/`1440p` `timestamp-query` GPU timings.

## Verification & Measurements (Apple Metal 3 Hardware GPU)

- `biome check packages/render/src/models/`: PASS (`0` issues)
- `tsc --noEmit -p packages/render/tsconfig.json`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `wgsl`, `models`, `content-manifest`)
- `@arcward/render` Node Vitest `src/models/`: **8/8 files, 64/64 tests PASS** (`546 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/models/{pass,material/material}.browser.test.ts`: **2/2 files, 15/15 tests PASS** (`0` GPU validation errors):
  - `shadedMetal` luma = `0.037` (horizon sky-bounce in shade vs `0.000` black before)
  - `dayGlass` = `0.062` -> `nightGlass` = `0.010` vs `nightStone` = `0.002` (`6.2×` graceful night dimming, `5×` beacon legibility over stone)
  - `stoneExp` = `0.343` vs `stoneCav` = `0.108` (`3.18×` micro-cavity AO contrast)
  - Mixed-role `[metal, trim, stone, glass]` Prepass `depthCompare: 'equal'` parity: `maxDiff = 0.00e+0`
  - Real Apple Metal 3 `timestamp-query` (`64` mixed PBR instances):
    - `gpu.models laptop 1080p`: `p50 = 0.4164 ms / p95 = 1.2450 ms`
    - `gpu.models hero 1440p`: `p50 = 0.4502 ms / p95 = 1.0313 ms`
