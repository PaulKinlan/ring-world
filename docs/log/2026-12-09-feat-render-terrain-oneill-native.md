# 2026-12-09 — Native O'Neill Cylinder CDLOD Roots & Option B Window-Strip Cutout (`Refs #2219`)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-terrain-oneill-native`
- **Issue:** `Refs #2219`
- **Owned files:** strictly inside `packages/render/src/terrain/**`, `packages/render/src/horizon-skirt/**`, and this log file (zero edits to `packages/core`, `packages/render/src/water/`, `packages/render/src/sky/`, `apps/web/`, or `pnpm-lock.yaml`).

## What was built

1. **Dynamic CDLOD Root Level (`maxTerrainLevelForCircumference(C)`):**
   - Added pure exported `maxTerrainLevelForCircumference(circumferenceM)` in `packages/render/src/terrain/select.ts`: returns the highest quadtree level `L ∈ [0, MAX_TILE_LEVEL]` whose `tileEdgeM(L)` cleanly divides `circumferenceM` (e.g., **`L = 6` (`4,096 m`, 5 roots around)** for native Island Three `C = 20,480 m`, **`L = 8` (`16,384 m`, 3 roots around)** for Rama `C = 49,152 m`, and unchanged **`L = 12` (`262,144 m`)** for all open rings `C >= 262,144 m`).
   - Open rings (`rootLevel === 12`) keep the exact unchanged WASM `selectTilesIntoWasm` fast path (100% bit-exact open-ring invariance). Small native cylinders (`rootLevel < 12`) route cleanly through `selectTilesIntoTs` seeded at `rootLevel`.
   - Updated `packages/render/src/terrain/stream.ts` (fallback root climbing, surrounding-root pinning, `#findResidentAncestor`) and `packages/render/src/terrain/pass.ts` (CDLOD parent morph lookup, `#lookupTileHeightBounds`, `#emitPrefetch`, `#sampleReferenceHeight`) so no tile above `rootLevel` is ever requested or queried on native cylinders.

2. **Option B Window-Strip Cutout (`terrain.wgsl` + prepass + `horizon-skirt/skirt.wgsl`):**
   - Packed `bandPairs = windowBandPairCount(ring)` and `bandPairs / circumferenceM` into existing unused `terrain.detail.zw` slots (`TerrainParams` stays 64 bytes; `0` on open rings & Option A) and into a new `skirt.band.x` slot in `SkirtUniforms` (`SKIRT_UNIFORM_FLOATS = 24`, `96 B`; `0` on open rings & Option A).
   - Computed continuous unwrapped `sBandCoord = (camSNorm + ds / C) * bandPairs` in the vertex shaders (zero wrap discontinuity across `s = 0`) and passed it through `waterState.w` (`VOut`), `waterState.z` (`PrepassVOut`), `cylCosSin.z` (`PrepassFarVOut`), and `sBandCoord` (`horizon-skirt` `VOut` / `PrepassVOut`).
   - In all terrain & skirt fragment shaders (`fs`, `fsSurfaces`, `fsSurfacesFar`, `fsPrepass`, `fsPrepassFar`, `skirt.wgsl` `fs` & `fsPrepass`), uniformly gated on `> 0.0` and placed strictly after all fragment derivatives (100% Tint uniform-safe), discarded interior window-strip fragments (`fract(sBandCoord) ∈ (0.5125, 0.9875)`), preserving the `2.5%` strip-width (`0.0125` phase) structural retaining-wall lip along `0.0 / 0.5` matching `oneill.ts` (`0.015` border rib) so external 45° solar mirrors and deep-space stars shine straight through all three 60° window bands.

## Verification & Measurements

- **Biome check:** `pnpm exec biome check packages/render/src/terrain/ packages/render/src/horizon-skirt/` — 54 files, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo static checks:** `node tools/check/src/cli.ts` — 15/15 PASS.
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run --project node src/terrain/ src/horizon-skirt/` — **15/15 files, 109/109 tests PASS** (`render-terrain-select-wasm` 1440p high `0.1446 ms`, `synthetic-wasm` `0.405 ms`, `cache.test` `0.131 ms`).
- **Real Apple Metal 3 Chromium WebGPU tests (`--project chromium-isolated`):**
  - `src/terrain/oneill-native.browser.test.ts` (**2/2 PASS**, `1,923 ms`): native `C = 20,480 m` Island Three Banded streams level-6 roots, renders Land Strip 0 solid, discards Window Strip 0 (`0` lit pixels) in M1.5 `PrepassPass` + `TerrainPass` AND `OverviewSkirtPass`, and keeps Option A continuous-land solid at the exact same `sNorm = 0.25`.
  - `src/terrain/pass.browser.test.ts` (**18/18 PASS**, `6,032 ms`): **`terrain golden: 0 of 9216 pixels differ`**, great-ring seam vs far `2/9216`, fly path `0` cracks/holes, `0` GPU errors.
  - `src/horizon-skirt/pass.browser.test.ts` (**3/3 PASS**, `1,554 ms`): `encodeMs = 0.006 ms`.
  - `src/terrain/surfaces-wiring.browser.test.ts`, `src/terrain/ocean-seam.browser.test.ts`, `src/terrain/water-glint.browser.test.ts` (**3/3 files, 9/9 PASS**, `2.34 s`): all `fsSurfaces`/`fsSurfacesFar`/`fsPrepass`/`fsPrepassFar` variants verified clean on Metal 3.
