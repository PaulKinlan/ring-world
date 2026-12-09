# 2026-12-09 — Stabilize `ModelPass` `ModelStore` streaming test against manifest ordering

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-render-models-pass-test-crossfade`
- **Issue:** `Refs #1115, #1434`

## Root Cause & Fix

`packages/render/src/models/pass.test.ts` (`streams real published .glb models via setManifest() + ModelStore and draws directly from GPU buffers (#1434)`) passes `packInstances(1)` (placing `modelIndex = 0` at `x = 20 m`, `heightPx = 900`, `fov = 1.0`) and asserts `expect(pass.stats.drawsLit).toBe(1)`.

Publishing `craft/flycycle` (`radius = 1.7530 m`) in `assets/models/manifest.json` makes `craft/flycycle` sort to `manifest.models[0]`. At `x = 20 m`, its projected diameter (`144.4 px`) lands inside the default `MODEL_LOD_THRESHOLDS_PX[0] = 160 px ± 0.2 oct` (`139.3..183.8 px`) cross-fade band, intentionally drawing both LOD 0 and LOD 1 (`drawsLit === 2`).

Updated that streaming test to instantiate `new ModelPass({ lodBandOctaves: 0 })` so `ModelPass` draws a single discrete LOD regardless of which model occupies `manifest.models[0]`.

## Verification

- `pnpm --filter @arcward/render exec biome check src/models/pass.test.ts`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`
- `node tools/check/src/cli.ts`
