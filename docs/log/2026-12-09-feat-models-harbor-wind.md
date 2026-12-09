# Session Log: Procedural `harbor-pier` & `alpine-turbine` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-harbor-wind`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D `station` model generators inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/harbor-wind.test.ts`:

1. **`tools/models/generate/harbor-pier.ts`** (`ModelKind = 'station'`):
   - **Coastal Harbor Jetty Pier & Mooring Crane** (`5.2 m × 4.6 m × 14.0 m`): stepped stone quay abutment at `-z`, 14 cylindrical timber pilings grounded flush on `y = 0` with diagonal cross-braces, 22-plank timber jetty deck extending seaward to `+z` (`z = +7.00 m`) with continuous rub curbs & 6 metal T-shaped mooring cleats, cantilevered swept harbor crane davit with hoist block rising to `y = 4.60 m`, and a seaward `+z` pierhead `glass` navigation beacon lantern.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/alpine-turbine.ts`** (`ModelKind = 'station'`):
   - **Highland Darrieus Helical Wind-Vane & Weather Spire** (`5.0 m × 13.5 m × 5.0 m`): stepped anchored alpine stone foundation pedestal grounded flush on `y = 0` with projecting `+z` service hatch & step, tapered 4-leg structural metal lattice mast with diagonal bracing, central generator cowling & rotor shaft, 3 sweeping helical Darrieus vertical-axis airfoil blades with 6 radial spoke arms, upper anemometer telemetry ring with 4 perimeter cup assemblies & `+z` directional wind-vane arrow, and a zenith `glass` aviation warning beacon reaching `y = 13.50 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `harbor-pier` | `station` | `6,121` | `[5944, 5000, 1000]` | `219,952 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `alpine-turbine` | `station` | `5,316` | `[5550, 5000, 1000]` | `198,272 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/harbor-pier.ts tools/models/generate/alpine-turbine.ts tools/models/src/harbor-wind.test.ts` — PASS
- `pnpm --filter @arcward/tool-models typecheck` — PASS
- `pnpm --filter @arcward/tool-models test` — PASS (including `src/harbor-wind.test.ts` 4/4)
- `node tools/check/src/cli.ts` — PASS (`15/15` checks)
