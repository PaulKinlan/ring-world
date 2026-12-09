# 2026-12-09 — Procedural Solar Observation Dirigible Generator (`solar-dirigible`)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-solar-dirigible`
- **Scope:** Strictly additive lighter-than-air craft generator `tools/models/generate/solar-dirigible.ts` + `tools/models/src/solar-dirigible.test.ts` (zero edits to existing generators, tests, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

- **`tools/models/generate/solar-dirigible.ts` (`ModelKind = 'craft'`):**
  - Sleek **Arcward Solar Observation Dirigible / Gondola** (`6.8 × 6.4 × 16.0 m`, grounded flush on `y = 0.0` via twin gondola landing skids, symmetric across `x = 0`, `+z` forward mooring nose cone).
  - Built from closed CCW 2-manifold solids: 32-station × 32-sided ribbed lenticular-teardrop lifting envelope with dorsal solar-collector bands, 8 external longitudinal structural ribs, and metallic `+z` mooring nose cap; underslung 24-sided panoramic `glass` observation gondola cradled by 6 diagonal metal suspension struts and twin upturned landing skids; twin side-outrigger ducted electric propulsor nacelles on airfoil pylons; and 4 swept cruciform tail stabilizer fins (`±x, ±y`) with accent rudder tips.
  - Per-model materials (`SOLAR_DIRIGIBLE_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 6 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'glass']`.
- **`tools/models/src/solar-dirigible.test.ts`:**
  - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges), strictly positive enclosed volume, nominal bounds / `y = 0` grounding / `x` symmetry / `+z` nose orientation, unique `isModelMaterialName` materials (all 6 slots active), `loadGeneratorMesh`, 3 progressive `craft` LODs (`[15000, 4000, 800]`), GLB round-trip (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `solar-dirigible` | `craft` | `4,983` | `[5480, 4000, 800]` | `182,656 B` | `0 / 0 / 0` |

- `biome check` (`solar-dirigible.ts`, `solar-dirigible.test.ts`): PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`11/11` files, `131/131` tests)
- `node tools/check/src/cli.ts`: PASS (`15/15` repo checks)
