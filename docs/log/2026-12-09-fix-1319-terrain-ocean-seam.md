# Log: fix(#1319) PR 1/2 — TerrainPass distant ocean crossfade floor & grazing Fresnel sky reflection

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts`)
- **Issue:** `Refs #1319` (PR 1/2 — `TerrainPass` WGSL; PR 2/2 will follow on `packages/render/src/horizon-skirt/skirt.wgsl` once PR #1272 lands)
- **Branch:** `antigravity/fix-1319-terrain-ocean-seam`

## What I did

1. **Clamped far suppressed ocean seabed height in `packages/render/src/terrain/terrain.wgsl`:**
   - Replaced `suppressWaterAt` with `suppressWaterStateAt(ds, du, dz, suppressBefore) -> vec2<f32>` returning `(suppressWater, farFloorBlend)` where `farFloorBlend` is `0.0` inside `1600 m` 3D camera distance (ramping via `smoothstep(1600.0, 3600.0, dist3d)`).
   - Updated `resolveWaterSample` so that inside `1600 m` (`farFloorBlend == 0`), behavior is bit-for-bit identical to `#413` (preserving near shallow refraction, underwater diving, and carved seabeds), while beyond `1600..3600 m` suppressed deep-ocean seabed clamps to `max(r, waterLevel - 10.0)` — strictly below `WaterPass` wave troughs (`>= -2 m`) so `WaterPass` never depth-clips, and `36..136 m` above `HorizonSkirtPass` (`-46..-146 m`) so the skirt can never poke through during the `14..16.1 km` `WaterPass` crossfade or under high-altitude (`h = 12 km`) Level 7 tiles.
   - Stored `effectiveSuppress = sw.x * (1.0 - sw.y)` in `out.cylAndMorph.w` (and gated `suppressFrac` per-pixel by `1.0 - smoothstep(1600.0, 3600.0, distM)` in `fs()`), so both `fs()` and `fsPrepass()` treat distant/high-altitude ocean tiles as flat ocean water rather than brown `seabedMaterial` fallback.
2. **Matched grazing Schlick Fresnel sky reflection on distant M1.5 `TerrainPass` ocean:**
   - Added a grazing Schlick Fresnel sky reflection block immediately after `let color = shadedAlbedo * hemi + diffuse + spec;` (leaving all `pass.ts` shader splice anchors verbatim), gated by `shoreWater > 0.01 && terrain.detail.y > 0.0 && distM > 2000.0`, ramping in over `2..10 km`, calibrated to `skyNearAtmosphere` / `WaterPass` horizon sky radiance, tinted by `sunCol`, and smoothly collapsing to dark starlit ocean at `sunVis == 0` (night / total eclipse).
   - Preserves M1 (`terrain.detail.y == 0`) bit-for-bit.
3. **Added disjoint WebGPU regression suite `packages/render/src/terrain/ocean-seam.browser.test.ts`:**
   - Verifies `4..16 km` suppressed ocean stays clamped `>= -10.5 m` (never plunging to `-2000 m`), settles at `0 m` beyond `16.1 km`, displays grazing sky reflection brighter than dark diffuse M1 slate, stays dark at `sunVis == 0`, renders blue ocean (not brown seabed) at `12 km` altitude, and preserves near (`< 1600 m`) `-40 m` carved seabeds verbatim.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`biome check .`): **PASS** (`386` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **10/10 files, 74/74 tests PASS** (`725 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/ocean-seam.browser.test.ts src/terrain/pass.browser.test.ts src/water/pass.browser.test.ts`: **3/3 files, 22/22 tests PASS** (`terrain golden: 0 of 9216 pixels differ`)
- `node tools/bench/visual/cli.ts --hardware` (Apple Metal 3, `1920x1080`): **4/4 PASS** (`ref-first-light` `0.01%`, `ref-from-the-ridge` `0.79%`, `ref-into-the-star` `0.03%`, `ref-long-dusk` `0.01%`)

## Left unfinished

- PR 2/2 (`Closes #1319`): calibrate `packages/render/src/horizon-skirt/skirt.wgsl:204-208` `skyBase` reflection lift to match `WaterPass`/`TerrainPass` seamlessly once open PR #1272 (`horizon-skirt`) merges to `main`.
