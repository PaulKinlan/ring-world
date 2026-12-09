# 2026-12-09 — Astronomical & Highland 3D Generators (`arch-sundial` & `rim-observatory`)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-builder-observatory`
- **Scope:** Strictly additive astronomical/highland procedural 3D model generators in `tools/models/generate/` + dedicated test suite in `tools/models/src/builder-observatory.test.ts` (zero edits to existing generators, tests, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/arch-sundial.ts` (`ModelKind = 'ruin'`):**
   - Monumental **Ringworld Meridian Arch-Dial Sanctuary** (`14.0 × 12.0 × 8.0 m`, grounded flush on `y = 0`, symmetric across `x = 0`, `+z` ceremonial approach ramp & solstice sightline).
   - Built from closed CCW 2-manifold solids: stepped carved stone octagonal-rectangle sanctuary terrace plinth with 4 projecting `+z` ceremonial approach steps and central inlaid solar-noon glass medallion, paired monumental tapered sightline pylons (`±x`) with carved accent chevrons and cantilevered metal equinox calibration arms, sweeping 56-station inclined meridian dial arch crowned with 11 graduated solstice hour-marker fins reaching `y = 12.00 m`, and twin tilted suspended metallic horizon/gimbal rings cradling a central faceted `glass` solar-focus prism bipyramid.
   - Per-model materials (`ARCH_SUNDIAL_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
2. **`tools/models/generate/rim-observatory.ts` (`ModelKind = 'station'`):**
   - **Highland Rim-Wall Observatory Dome** (`11.0 × 9.2 × 11.0 m`, grounded flush on `y = 0`, symmetric across `x = 0`, `+z` entry portico & skyward viewing slit).
   - Built from closed CCW 2-manifold solids: stepped 16-sided highland stone foundation drum with projecting `+z` sheltered entry portico, armored glass-transom door, and 3 stone approach stairs, cantilevered 32-sided elevated observation catwalk braced by 12 diagonal corbel struts and enclosed by a 12-stanchion metal balustrade with twin handrails, 36-sided ribbed metallic shuttered observatory dome with 10 external meridian ribs and twin continuous arched viewing-slit shutter rails, protruding 36-sided optical telescope barrel & faceted `glass` objective lens aimed skyward (`+z, +y`) toward the overhead arch, and a rear deep-sky telemetry antenna mast reaching `y = 9.20 m`.
   - Per-model materials (`RIM_OBSERVATORY_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
3. **`tools/models/src/builder-observatory.test.ts`:**
   - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges), strictly positive enclosed volume, nominal bounds / `y = 0` grounding / `x` symmetry / `+z` front orientation, valid unique `isModelMaterialName` per-model materials (all 7 slots active), `loadGeneratorMesh` discovery, 3 progressive LODs (`ruin`: `[12000, 3000, 600]`, `station`: `[20000, 5000, 1000]`), GLB encode/decode (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `arch-sundial` | `ruin` | `4,276` | `[3416, 3000, 600]` | `146,084 B` | `0 / 0 / 0` |
| `rim-observatory` | `station` | `6,059` | `[6036, 5000, 1000]` | `219,020 B` | `0 / 0 / 0` |

- `biome check` (`arch-sundial.ts`, `rim-observatory.ts`, `builder-observatory.test.ts`): PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`9/9` files, `125/125` tests)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks)
