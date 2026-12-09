# Session Log: Procedural `mirror-heliostat` & `coral-observatory` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-heliostat-observatory`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D model generators strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/heliostat-observatory.test.ts`:

1. **`tools/models/generate/mirror-heliostat.ts`** (`ModelKind = 'station'`):
   - **Articulated Solar Mirror Heliostat Array** (`~8.4 m × 9.6 m × 7.2 m`): beveled 16-sided stepped stone anchor plinth grounded flush on `y = 0` with 8 radiating stone buttresses, 12 tie-down bolts, and `+z` service steps & telemetry box; azimuth slewing-ring gear drum & heavy turntable saddle; twin outward-canted forged A-frame azimuth/elevation yoke arms with circular trunnion bearing drums and twin elevation hydraulic actuators; rear space-frame counterweight truss carrying twin sculpted cast-alloy ballast blocks; 19-cell honeycomb hex-segmented `glass` solar mirror reflector dish (1 central + 6 inner + 12 outer beveled hexagonal facets in chamfered alloy bezels tilted `38°` skyward toward `+z`); forward tripod optical flux-sensor boom & upper solar-tracking collimation spire reaching exact `y = 9.60 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/coral-observatory.ts`** (`ModelKind = 'station'`):
   - **Coastal/Atoll Glass-Domed Marine Research Pavilion** (`~9.6 m × 10.2 m × 10.6 m`): 8 outward-battered stone caisson footings grounded flush on `y = 0` paired with alloy stilt columns, perimeter diagonal X-bracing, and central submerged coral moonpool caisson with translucent `glass` collar; projecting `+z` reef-dive landing pier on 4 battered stone pilings with 4 maritime mooring bollards & safety handrails; cantilevered 24-sided circular observation deck (`r = 4.48 m`) with radial underside girders, perimeter balustrade, and a sweeping 18-step exterior spiral access gallery ascending `200°` to the upper cornice overhang; 24-sided panoramic `glass` observation rotunda with 12 alloy mullions, cantilevered solar-shade cornice, ribbed hemispherical `glass` observation dome with 12 meridian arch ribs & cupola lantern; tapered tidal-gauge & oceanographic telemetry mast reaching exact `y = 10.20 m` with twin cross-arm booms and solar collector fins.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `mirror-heliostat` | `station` | `8,575` | `[5852, 5000, 1000]` | `278,312 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `coral-observatory` | `station` | `12,308` | `[8656, 5000, 1000]` | `384,728 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/mirror-heliostat.ts tools/models/generate/coral-observatory.ts tools/models/src/heliostat-observatory.test.ts` — PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test` — PASS (`20/20` files, `167/167` tests in `9.28 s`, including `src/heliostat-observatory.test.ts` `4/4`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks incl. `models`, `determinism`, `layers`, `exports`, `test-hygiene`)
