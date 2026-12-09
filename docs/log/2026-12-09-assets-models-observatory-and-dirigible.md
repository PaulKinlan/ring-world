# Session Log: Publish `arch-sundial`, `rim-observatory`, and `solar-dirigible` Runtime GLBs (`21` Total Models)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-observatory-and-dirigible`

## Summary

Published 3 newly merged procedural 3D model generators into `assets/models/` via `pnpm models import`, expanding Arcward's committed runtime GLB catalog from `18` -> **`21` models**, each with 3 progressive LODs, `SOURCE.md` provenance (Rule 5), content-hashed `.glb`, and updated `assets/models/manifest.json`:

1. **`ruin/arch-sundial`** (`tools/models/generate/arch-sundial.ts`, export `buildArchSundialModel`):
   - `assets/models/ruin/arch-sundial/arch-sundial.8ed403b0.glb` — **`146,084 B`**, `4,276` verts, 3 LODs (`[3416, 3000, 600]`)
2. **`station/rim-observatory`** (`tools/models/generate/rim-observatory.ts`, export `buildRimObservatoryModel`):
   - `assets/models/station/rim-observatory/rim-observatory.e5c91a1d.glb` — **`219,020 B`**, `6,059` verts, 3 LODs (`[6036, 5000, 1000]`)
3. **`craft/solar-dirigible`** (`tools/models/generate/solar-dirigible.ts`, export `buildSolarDirigibleModel`):
   - `assets/models/craft/solar-dirigible/solar-dirigible.dd216c55.glb` — **`182,656 B`**, `4,983` verts, 3 LODs (`[5480, 4000, 800]`)

## Verification

- `pnpm models check` — PASS (`21` models in `assets/models`)
- `node tools/check/src/cli.ts` — PASS (`15/15` checks)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts` — PASS (`2/2` files, `11/11` tests; real WASM + TS GLB decoder verified across all 21 assets)
