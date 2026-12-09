# 2026-12-09 — Coastal Craft & Beacon 3D Generators (`hydro-skiff` & `lighthouse-spire`)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-coastal-structures`
- **Scope:** Strictly additive maritime/coastal procedural 3D model generators in `tools/models/generate/` + dedicated test suite in `tools/models/src/coastal-structures.test.ts` (zero edits to existing generators, tests, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/hydro-skiff.ts` (`ModelKind = 'craft'`):**
   - Sleek **Arcward Coastal Hydro-Skiff / Hover-Catamaran** (`3.40 m` wide × `1.80 m` tall × `7.20 m` long, grounded flush on `y = 0`, symmetric across `x = 0`, `+z` forward twin-hull bows, pairing with turquoise->cobalt water bathymetry `#2496` and `archipelago-v1` islands).
   - Built from closed CCW 2-manifold solids: twin 23-station wave-piercing catamaran pontoon hulls with chine rub-rails and bow racing chevrons, aerodynamic bridged central deck, submerged forward cross-hydrofoil wing, streamlined cockpit superstructure with 28-sided panoramic swept `glass` canopy, twin forward headlamp pods, twin side deck grab rails, twin aft 24-sided ducted hydro-jet thruster nacelles with stabilizing rudder fins, and a swept dorsal maritime comms & lidar fin reaching `y = 1.80 m`.
   - Per-model materials (`HYDRO_SKIFF_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 6 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'glass']`.
2. **`tools/models/generate/lighthouse-spire.ts` (`ModelKind = 'station'`):**
   - **Ring-Sea Coastal Lighthouse & Tide Beacon Spire** (`6.0 m` wide × `15.0 m` tall × `6.0 m` deep, grounded flush on `y = 0`, symmetric across `x = 0`, sheltered entry portico & stepped approach stairs facing `+z`).
   - Built from closed CCW 2-manifold solids: stepped 16-sided armored stone breakwater plinth with 7 radial storm-wave buttress spurs, projecting `+z` entry portico with recessed armored glass-transom door and 3 stone approach stairs, 36-sided tapered coastal tower with bold maritime daymark stripes, 8 full-height vertical exterior ribs, 6 projecting porthole windows, cantilevered 36-sided circular gallery deck braced by 12 corbel brackets and ringed by a 12-stanchion metal balustrade, panoramic 36-sided `glass` Fresnel lantern chamber framed by 12 metal astragals enclosing a faceted inner crystal Fresnel lens drum, storm cupola dome, accent ventilator ball, and lightning/tide-beacon spire rising to `y = 15.00 m`.
   - Per-model materials (`LIGHTHOUSE_SPIRE_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
3. **`tools/models/src/coastal-structures.test.ts`:**
   - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges), strictly positive enclosed volume, nominal bounds / `y = 0` grounding / `x` symmetry / `+z` forward bow & portico alignment, valid unique `isModelMaterialName` per-model materials (all actively referenced), `loadGeneratorMesh` discovery, 3 progressive LODs within `MODEL_LIMITS.craft` (`[15000, 4000, 800]`) and `MODEL_LIMITS.station` (`[20000, 5000, 1000]`), GLB encode/decode (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `hydro-skiff` | `craft` | `3,277` | `[4232, 4000, 800]` | `134,240 B` | `0 / 0 / 0` |
| `lighthouse-spire` | `station` | `5,891` | `[5502, 5000, 1000]` | `211,780 B` | `0 / 0 / 0` |

- `biome check` (`hydro-skiff.ts`, `lighthouse-spire.ts`, `coastal-structures.test.ts`): PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`9/9` files, `125/125` tests)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks)
