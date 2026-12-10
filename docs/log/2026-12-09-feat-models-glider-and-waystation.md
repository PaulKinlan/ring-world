# 2026-12-09 — Procedural Glider Wing & Waystation Pavilion Generators

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-glider-and-waystation`
- **Scope:** Strictly additive procedural 3D model generators in `tools/models/generate/` + full-pipeline tests in `tools/models/src/glider-and-waystation.test.ts` (zero edits to `transit-portal.ts`, `lore-obelisk.ts`, `hero-landmarks.test.ts`, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/glider-wing.ts` (`ModelKind = 'craft'`):**
   - Sleek swept rigid-wing / ribbed-canopy **Arcward Glider** (`8.50 m` span × `1.42 m` height × `2.60 m` length, base grounded at `y = 0.0`, symmetric across `x = 0`, **`+z` forward nose** matching `flycycle.ts` `#2410` and Suit -> Glider handoff `#2467`).
   - Built from closed CCW 2-manifold solids: continuous 64-station cambered gull-swept NACA-inspired airfoil wing tapering into upturned forward-swept aerodynamic wingtips, 14 external aerodynamic canopy ribs, sculpted fuselage fairing pod with pointed `+z` nose cone, dorsal glass skylight visor, aero spine fin, and continuous underside pitot/variometer probe, underslung pilot harness cradle, trapezoid control A-frame & grip bar, twin upturned landing skids resting flush on `y = 0`, twin swept aft control booms with angled V-tail stabilizers and horizontal trim bridge, and paired under-wing thermal-sensor pods.
   - Per-model materials (`GLIDER_WING_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 6 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'glass']`.
2. **`tools/models/generate/waystation-pavilion.ts` (`ModelKind = 'station'`):**
   - Sheltered **Ringworld Trailhead / Expedition Waystation Pavilion** (`14.0 m` wide × `8.6 m` tall × `12.4 m` deep, base grounded at `y = 0.0`, symmetric across `x = 0`, front entrance and cantilevered landing pad facing **`+z`**, pairing with `?flags=expedition-loop` `#2422` and `?flags=weather-coupled` `#2477`).
   - Built from closed CCW 2-manifold solids: stepped octagonal stone foundation plinth and chamfered pavilion deck, raised metal compass plinth with 8-point accent compass rose (elongated `+z` heading needle) and glass survey core, forward cantilevered landing pad apron (`z = +3.65..+7.20 m`) with entry steps, metal guide rails, and 4 corner accent touchdown bollards, 5 swept arching structural canopy ribs grounded on stone anchor piers supporting segmented curved weather-canopy panels and a crown glass clerestory skylight, rear curved stone windbreak parapet with horizontal storm louvers, paired trailhead benches, a `+z`-facing expedition wayfinder console, 4 deck storm-lantern bollards, and a swept cantilevered metal beacon lantern mast rising to `y = 8.60 m` with tension stays, anemometer cross-arms, and faceted glass beacon lantern crystal.
   - Per-model materials (`WAYSTATION_PAVILION_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
3. **`tools/models/src/glider-and-waystation.test.ts`:**
   - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open edges, `0` non-manifold edges), strictly positive enclosed volume (CCW outward winding), nominal bounds & `y = 0` grounding & `x` symmetry, explicit `+z` forward nose / landing-pad orientation, valid unique `isModelMaterialName` per-model material slots (all actively referenced), `loadGeneratorMesh` discovery, 3 progressive LODs within `MODEL_LIMITS.craft` (`[15000, 4000, 800]`) and `MODEL_LIMITS.station` (`[20000, 5000, 1000]`), `packSharedLods` + `bakeMasks` + `encodeModelGlb` / `decodeModelGlb` (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `glider-wing` | `craft` | `5,631` | `[6354, 4000, 800]` | `203,484 B` | `0 / 0 / 0` |
| `waystation-pavilion` | `station` | `7,254` | `[5980, 5000, 1000]` | `247,340 B` | `0 / 0 / 0` |

- `biome check` (`glider-wing.ts`, `waystation-pavilion.ts`, `glider-and-waystation.test.ts`): PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`7/7` files, `111/111` tests)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks)
