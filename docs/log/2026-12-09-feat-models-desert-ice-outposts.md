# Session Log: Procedural `desert-pavilion` & `ice-outpost` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-desert-ice-outposts`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D `station` model generators strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/desert-ice-outposts.test.ts`:

1. **`tools/models/generate/desert-pavilion.ts`** (`ModelKind = 'station'`):
   - **Solar-Shaded Nomad Oasis Pavilion** (`7.6 m × 5.4 m × 8.2 m`): stepped sandstone foundation plinth & 14-plank raised oasis timber deck grounded flush on `y = 0` with projecting `+z` entry steps, 4 inclined timber-and-alloy corner masts anchored by outward tension guy-stays & stone tie-blocks, sweeping `34 × 34` closed thickened hyperbolic-paraboloid tensioned shade canopy projecting over the `+z` awning entry, and a rear `-z` atmospheric water cistern drum flanked by inclined translucent `glass` solar dew-condenser panels.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/ice-outpost.ts`** (`ModelKind = 'station'`):
   - **Elevated Geodesic Polar Glaciology Outpost** (`7.2 m × 8.6 m × 7.8 m`): 6 anchored stone ice-pier footings grounded flush on `y = 0` supporting 6 braced elevation stilts + non-coincident X-braces lifting the insulated thermal platform & catwalk handrail to `y = 2.0 m`, 56-sided multi-band geodesic polar habitat dome crowned by a panoramic `glass` zenith sky-observation cupola, projecting `+z` heated airlock vestibule & 6-step armored entry stair descending to `y = 0`, and a polar wind-vane telemetry mast rising cleanly to `y = 8.60 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `desert-pavilion` | `station` | `5,018` | `[6280, 5000, 1000]` | `195,508 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `ice-outpost` | `station` | `6,143` | `[5728, 5000, 1000]` | `219,196 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/desert-pavilion.ts tools/models/generate/ice-outpost.ts tools/models/src/desert-ice-outposts.test.ts` — PASS
- `pnpm --filter @arcward/tool-models typecheck` — PASS
- `pnpm --filter @arcward/tool-models test` — PASS (including `src/desert-ice-outposts.test.ts` 4/4)
- `node tools/check/src/cli.ts` — PASS (`15/15` checks)
