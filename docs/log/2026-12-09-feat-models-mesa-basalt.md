# Session Log: Procedural `mesa-sun-temple` & `basalt-sea-lighthouse` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-mesa-basalt`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D model generators pairing with `mesa-buttes-v1` and `basalt-columns-v1` strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/mesa-basalt-models.test.ts`:

1. **`tools/models/generate/mesa-sun-temple.ts`** (`ModelKind = 'ruin'`):
   - **Stepped Sandstone Solar-Alignment Sanctuary** (`~9.4 m × 8.6 m × 10.6 m`): three-tier stepped sandstone ziggurat terrace grounded flush on `y = 0`, cantilevered `+z` solar altar terrace & 6-step ceremonial staircase with flanking cheek balustrades, twin monumental battered solstice pylons (`x = ±2.58 m`) with bronze solar-disc medallions & overhead lintel framing a suspended solstice alignment oculus ring, colonnaded 10-column peristyle court with 4 corner bronze braziers & sunken octagonal `glass` mirror basin, and central hemispherical translucent `glass` solar oculus dome embraced by 12 bronze meridian ribs + crowning solstice gnomon spire reaching exact `y = 8.60 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/basalt-sea-lighthouse.ts`** (`ModelKind = 'station'`):
   - **Octagonal Dark-Basalt Sea-Stack Lighthouse** (`~8.4 m × 14.8 m × 9.6 m`): stepped sea-stack basalt foundation grounded flush on `y = 0` encircled by 24 staggered hexagonal basalt column clusters gripping the coastal rock, vaulted keeper's annex facing `+z` with 4-step stone landing, pitched slate roof & glazed arched portal/portholes, battered 16-flute lighthouse shaft with marine-visibility daymark band, 8 vertical stair slit windows & 8 corbeled stone brackets, cantilevered iron gallery catwalk with 16 balustrade stanchions, double safety rails & `+z` maritime foghorn projector, faceted 16-sided `glass` Fresnel lantern room housing an internal optical prism drum, and ribbed bronze cupola dome + lightning finial reaching exact `y = 14.80 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `mesa-sun-temple` | `ruin` | `6,241` | `[4388, 3000, 600]` | `199,104 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `basalt-sea-lighthouse` | `station` | `8,380` | `[5780, 5000, 1000]` | `273,184 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/mesa-sun-temple.ts tools/models/generate/basalt-sea-lighthouse.ts tools/models/src/mesa-basalt-models.test.ts` — PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test` — PASS (`22/22` files, `175/175` tests in `9.69 s`, including `src/mesa-basalt-models.test.ts` `4/4`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks incl. `models`, `determinism`, `layers`, `exports`, `test-hygiene`)
