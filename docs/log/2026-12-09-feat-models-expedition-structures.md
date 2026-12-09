# 2026-12-09 — Expedition & Landscape-Crossing 3D Generators (`arch-footbridge` & `explorer-bivouac`)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-expedition-structures`
- **Scope:** Strictly additive expedition & bridge procedural 3D model generators in `tools/models/generate/` + dedicated test suite in `tools/models/src/expedition-structures.test.ts` (zero edits to existing generators, tests, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/arch-footbridge.ts` (`ModelKind = 'station'`):**
   - Sweeping **Ringworld Parabolic Arch Footbridge** (`16.0 m` span × `6.2 m` tall × `4.8 m` wide, grounded flush on `y = 0`, symmetric across `x = 0`, `+z` scenic overlook bay).
   - Built from closed CCW 2-manifold solids: stepped stone bridgehead abutments & arch-springing piers at `±x`, 28-station cambered boardwalk deck with central `+z` scenic overlook bay, twin 32-station parabolic metal arch ribs rising to `y = 6.20 m` braced overhead by 5 transverse wind tie beams, 14 vertical metal suspender rods, twin continuous cambered safety handrails on 18 stanchions, and 4 corner bridgehead stone/metal lantern posts with faceted `glass` chambers.
   - Per-model materials (`ARCH_FOOTBRIDGE_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
2. **`tools/models/generate/explorer-bivouac.ts` (`ModelKind = 'station'`):**
   - **Geodesic Expedition Bivouac Dome & Solar Wing** (`5.4 × 3.8 × 5.4 m`, grounded flush on `y = 0`, symmetric across `x = 0`, `+z` arched entry vestibule).
   - Built from closed CCW 2-manifold solids: 16-sided insulated ballast base deck with 8 perimeter leveling anchor pads, 24-sided segmented geodesic expedition shell dome with 12 curved external meridian ribs, 3 circumferential tension purlins & crown skylight oculus, projecting `+z` arched entry vestibule with recessed `glass` lantern viewport & accent beacon band, twin angled dual photovoltaic solar-collector wings (`±x`) on articulated metal gimbal booms, and a rear collapsible comms & weather-beacon mast rising to `y = 3.80 m`.
   - Per-model materials (`EXPLORER_BIVOUAC_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
3. **`tools/models/src/expedition-structures.test.ts`:**
   - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges), strictly positive enclosed volume, nominal bounds / `y = 0` grounding / `x` symmetry / `+z` front orientation, valid unique `isModelMaterialName` per-model materials (all 7 slots active), `loadGeneratorMesh` discovery, 3 progressive `station` LODs (`[20000, 5000, 1000]`), GLB encode/decode (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `arch-footbridge` | `station` | `6,100` | `[5286, 5000, 1000]` | `215,480 B` | `0 / 0 / 0` |
| `explorer-bivouac` | `station` | `5,318` | `[5476, 5000, 1000]` | `197,884 B` | `0 / 0 / 0` |

- `biome check` (`arch-footbridge.ts`, `explorer-bivouac.ts`, `expedition-structures.test.ts`): PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`12/12` files, `137/137` tests)
- `node tools/check/src/cli.ts`: PASS (`15/15` repo checks)
