# 2026-12-10 — Batch-publish 10 procedural 3D runtime GLBs (`75 -> 85` models)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-75-to-85-batch`
- **Scope:** Atomic `assets/models/**` batch publish of all 10 procedural 3D generators merged in `#3470`, `#3494`, `#3520`, `#3542`, and `#3563`, plus this session log (zero edits to `packages/core`, `tools/`, or `pnpm-lock.yaml`).

## Published Models (`75 -> 85`)

| # | Model ID | Kind | Source Generator | Export | GLB Artifact | Size | Verts |
| ---: | --- | --- | --- | --- | --- | ---: | ---: |
| 76 | `station/coral-tide-observatory` | `station` | `tools/models/generate/coral-tide-observatory.ts` | `buildCoralTideObservatoryModel` | `coral-tide-observatory.d0223b36.glb` | `539,720 B` | `19,320` |
| 77 | `station/starship-docking-cradle` | `station` | `tools/models/generate/starship-docking-cradle.ts` | `buildStarshipDockingCradleModel` | `starship-docking-cradle.85498d96.glb` | `530,984 B` | `18,984` |
| 78 | `station/alpine-glacier-shelter` | `station` | `tools/models/generate/alpine-glacier-shelter.ts` | `buildAlpineGlacierShelterModel` | `alpine-glacier-shelter.958aa25c.glb` | `500,096 B` | `17,796` |
| 79 | `ruin/canyon-wind-harp` | `ruin` | `tools/models/generate/canyon-wind-harp.ts` | `buildCanyonWindHarpModel` | `canyon-wind-harp.e34de24c.glb` | `319,400 B` | `11,400` |
| 80 | `station/mangrove-stilt-sanctuary` | `station` | `tools/models/generate/mangrove-stilt-sanctuary.ts` | `buildMangroveStiltSanctuaryModel` | `mangrove-stilt-sanctuary.945044fb.glb` | `448,616 B` | `15,816` |
| 81 | `ruin/obsidian-rift-monolith` | `ruin` | `tools/models/generate/obsidian-rift-monolith.ts` | `buildObsidianRiftMonolithModel` | `obsidian-rift-monolith.79b6c868.glb` | `296,312 B` | `10,512` |
| 82 | `station/fjord-tide-beacon` | `station` | `tools/models/generate/fjord-tide-beacon.ts` | `buildFjordTideBeaconModel` | `fjord-tide-beacon.cfdeb083.glb` | `521,624 B` | `18,624` |
| 83 | `ruin/caldera-canopy-tower` | `ruin` | `tools/models/generate/caldera-canopy-tower.ts` | `buildCalderaCanopyTowerModel` | `caldera-canopy-tower.57d26ba9.glb` | `387,724 B` | `14,028` |
| 84 | `station/maglev-portal-arch` | `station` | `tools/models/generate/maglev-portal-arch.ts` | `buildMaglevPortalArchModel` | `maglev-portal-arch.cd9e1abc.glb` | `503,840 B` | `17,940` |
| 85 | `ruin/builders-astrolabe-shrine` | `ruin` | `tools/models/generate/builders-astrolabe-shrine.ts` | `buildBuildersAstrolabeShrineModel` | `builders-astrolabe-shrine.4307e3c4.glb` | `320,336 B` | `11,436` |

## Verification

- `pnpm models check` — **85 models PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts` — **2/2 files PASS** (all 85 committed `.glb` assets decoded via `@arcward/render` WASM decoder)
