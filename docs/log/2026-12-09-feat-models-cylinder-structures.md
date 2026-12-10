# 2026-12-09 — O'Neill Cylinder Architectural 3D Generators (`terrarium-dome` & `axial-dock`)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-cylinder-structures`
- **Scope:** Strictly additive O'Neill Cylinder procedural 3D model generators in `tools/models/generate/` + dedicated test suite in `tools/models/src/cylinder-structures.test.ts` (zero edits to existing generators, tests, `assets/`, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/terrarium-dome.ts` (`ModelKind = 'station'`):**
   - Gerard K. O'Neill **Geodesic Agricultural Terrarium Dome** (`14.0 × 9.5 × 14.0 m`, grounded flush on `y = 0`, symmetric across `x = 0`, primary arrival airlock vestibule facing `+z`).
   - Built from closed CCW 2-manifold solids: stepped dodecagonal stone/metal terrace foundation plinth with 12 structural buttress piers, 6 faceted thick conservatory dome shell bands (lower opaque sun-shield skirt + 5 geodesic `glass` tiers), 12 curved structural meridian ribs + 5 circumferential metal ring purlins, twin entry airlock vestibules along `±z` (extended `+z` arrival portico with recessed glass pressure door and flanking beacon bollards), internal concentric hydroponic planter rings, crown cupola ring collar, and a central light-well spire rising cleanly to `y = 9.50 m`.
   - Per-model materials (`TERRARIUM_DOME_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
2. **`tools/models/generate/axial-dock.ts` (`ModelKind = 'station'`):**
   - **O'Neill Zero-G Axial Docking Hub & Beacon Spire** (`16.0 × 13.0 × 16.0 m`, grounded flush on `y = 0`, symmetric across `x = 0`, primary docking bay facing `+z`).
   - Built from closed CCW 2-manifold solids: stepped octagonal landing collar plinth with raised metallic docking ring, 4 radial pressurized docking arms extending along `±x`/`±z` to `r = 8.0 m` (extended `+z` primary bay with accent docking collar, recessed glass viewport, twin forward approach guide rails, and guide-light bollards), structural ground pylons and diagonal arm braces, central 24-sided pressurized hub core with 4 diagonal thermal radiator fin assemblies, panoramic 24-sided faceted `glass` observation cupola with 12 mullion guard ribs, and a zenith alignment mast reaching `y = 13.00 m` with 2 concentric docking alignment rings, 4 attitude-beacon vanes, and faceted glass zenith beacon crystal.
   - Per-model materials (`AXIAL_DOCK_MATERIALS`, all `MODEL_BASE_MATERIALS`, all 7 actively used): `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']`.
3. **`tools/models/src/cylinder-structures.test.ts`:**
   - Verifies array integrity, unit normals, UVs in `[0, 1]`, zero degenerate triangles, welded closed 2-manifold topology (`0` open/non-manifold edges), strictly positive enclosed volume, nominal bounds / `y = 0` grounding / `x` symmetry / `+z` front alignment, valid unique `isModelMaterialName` per-model materials (all actively referenced), `loadGeneratorMesh` discovery, 3 progressive `station` LODs (`[20000, 5000, 1000]`), GLB encode/decode (`< 1 MiB`), and byte-exact SHA-256 determinism.

## Measurements & Verification

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Open / Non-Manifold / Degen |
| --- | --- | ---: | --- | ---: | --- |
| `terrarium-dome` | `station` | `7,558` | `[6704, 5000, 1000]` | `258,996 B` | `0 / 0 / 0` |
| `axial-dock` | `station` | `6,448` | `[5552, 5000, 1000]` | `225,444 B` | `0 / 0 / 0` |

- `biome check` (`terrarium-dome.ts`, `axial-dock.ts`, `cylinder-structures.test.ts`): PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`8/8` files, `121/121` tests)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks)
