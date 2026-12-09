# Session Log: Publish `catamaran-sailer`, `sky-gondola`, `weather-mast`, and `sunken-amphitheater` Runtime GLBs (`33` Total Models)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-catamaran-and-amphitheater`

## Summary

Published 4 newly merged procedural 3D model generators into `assets/models/` via `pnpm models import`, expanding Arcward's committed runtime GLB catalog from `29` -> **`33` models**, each with 3 progressive LODs, `SOURCE.md` provenance (Rule 5), content-hashed `.glb`, and updated `assets/models/manifest.json`:

1. **`craft/catamaran-sailer`** (`tools/models/generate/catamaran-sailer.ts`, export `buildCatamaranSailerModel`):
   - `assets/models/craft/catamaran-sailer/catamaran-sailer.773825fa.glb` — **`148,548 B`**, `3,692` verts, 3 LODs (`[4958, 4000, 800]`)
2. **`craft/sky-gondola`** (`tools/models/generate/sky-gondola.ts`, export `buildSkyGondolaModel`):
   - `assets/models/craft/sky-gondola/sky-gondola.72677911.glb` — **`162,272 B`**, `4,323` verts, 3 LODs (`[4720, 4000, 800]`)
3. **`station/weather-mast`** (`tools/models/generate/weather-mast.ts`, export `buildWeatherMastModel`):
   - `assets/models/station/weather-mast/weather-mast.99c8f256.glb` — **`209,504 B`**, `5,689` verts, 3 LODs (`[5928, 5000, 1000]`)
4. **`ruin/sunken-amphitheater`** (`tools/models/generate/sunken-amphitheater.ts`, export `buildSunkenAmphitheaterModel`):
   - `assets/models/ruin/sunken-amphitheater/sunken-amphitheater.2d409c50.glb` — **`131,904 B`**, `3,678` verts, 3 LODs (`[3448, 3000, 600]`)

## Verification

- `pnpm models check` — PASS (`33` models in `assets/models`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts` — PASS (`2/2` files, `11/11` tests; real WASM + TS GLB decoder verified across all 33 assets)
