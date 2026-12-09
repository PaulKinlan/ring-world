# Session Log: Procedural `karst-cliff-pavilion` & `delta-stilted-mill` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-karst-delta`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D model generators pairing with `karst-towers-v1` and `braided-delta-v1` strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/karst-delta-models.test.ts`:

1. **`tools/models/generate/karst-cliff-pavilion.ts`** (`ModelKind = 'ruin'`):
   - **Karst Limestone Pinnacle Cliff Pavilion** (`~7.4 m × 9.8 m × 8.2 m`): stepped 12-sided carved limestone masonry foundation grounded flush on `y = 0` with 6 radiating stone corbel buttresses, projecting `+z` cantilevered cloud-bridge balcony on diagonal knee braces with timber balustrade, twin battered flanking suspension-cable anchor pylons (`x = ±2.95 m`, grounded on `y = 0`) with bronze cable saddles & tension tie-back/approach cables, two-tiered open timber pavilion with fluted columns, inner sanctuary core & translucent `glass` clerestory, dougong eaves brackets & sweeping upturned curved octagonal roofs, and crowning 12-sided translucent `glass` zenith sky-lantern & bronze spire finial reaching exact `y = 9.80 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/delta-stilted-mill.ts`** (`ModelKind = 'station'`):
   - **Braided-Delta Stilted Wind-Mill & Sluice Station** (`~9.6 m × 12.6 m × 10.4 m`): 8 battered stone-and-timber river pilings grounded flush on `y = 0` with diagonal timber X-bracing, central tidal sluice piers + shimmering `glass` water sill & 8-paddle undershot waterwheel drum, cantilevered `+z` riverboat landing pier on 4 stone pilings with mooring bollards & twin cargo davit hoists, cantilevered 16-sided alluvial work deck & tapered 12-sided stone-and-timber millhouse tower with recessed `glass` windows, forward `+z` 4-blade ribbed lattice sail rotor (`4.55 m` radius X-array with tapered spars, 5 lattice cross-ribs per blade, pitched sail panels & rear yaw-tail fin), and crowning 16-sided panoramic `glass` hydro-gauge observation cupola + tidal telemetry mast reaching exact `y = 12.60 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `karst-cliff-pavilion` | `ruin` | `5,441` | `[3656, 3000, 600]` | `175,512 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `delta-stilted-mill` | `station` | `8,112` | `[5620, 5000, 1000]` | `265,808 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/karst-cliff-pavilion.ts tools/models/generate/delta-stilted-mill.ts tools/models/src/karst-delta-models.test.ts` — PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test` — PASS (`21/21` files, `171/171` tests in `6.31 s`, including `src/karst-delta-models.test.ts` `4/4`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks incl. `models`, `determinism`, `layers`, `exports`, `test-hygiene`)
