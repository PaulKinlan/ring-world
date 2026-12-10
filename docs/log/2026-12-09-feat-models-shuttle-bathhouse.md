# Session Log: Procedural `orbital-shuttle` & `geothermal-bathhouse` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-shuttle-bathhouse`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D model generators strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/shuttle-bathhouse.test.ts`:

1. **`tools/models/generate/orbital-shuttle.ts`** (`ModelKind = 'craft'`):
   - **O'Neill Axial-Port Zero-G Commuter Shuttle** (`6.4 m × 2.8 m × 9.6 m`): faceted lifting-body fuselage lofted smoothly to `+z` nose with ceramic thermal-tile belly (`stone`), forward panoramic `glass` cockpit canopy & cabin skylights, swept stub delta wings with canted winglets & accent nav-stripes, twin tubular alloy landing skids grounded flush on `y = 0` with 6 non-coincident angled oleo struts, twin aft vectored parabolic thruster bells, dorsal axial docking collar (`y = 2.80 m`), and 4 corner RCS vernier pods.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/geothermal-bathhouse.ts`** (`ModelKind = 'ruin'`):
   - **Geothermal Hot-Spring Bathhouse Pavilion** (`7.4 m × 5.8 m × 8.2 m`): heavy stepped octagonal basalt masonry terrace grounded flush on `y = 0` with projecting `+z` ceremonial entry stairs, two concentric tiered basalt hot-spring soaking basins filled with translucent shimmering `glass` mineral water, 4 corner bronze geothermal steam vent chimneys, 8 faceted timber-and-alloy colonnade pillars with outward eave brackets, sweeping upturned cantilevered pavilion eaves, and a tiered upper steam-exhaust lantern cupola reaching `y = 5.80 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `orbital-shuttle` | `craft` | `3,666` | `[4568, 4000, 800]` | `145,584 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `geothermal-bathhouse` | `ruin` | `4,166` | `[3760, 3000, 600]` | `145,540 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/orbital-shuttle.ts tools/models/generate/geothermal-bathhouse.ts tools/models/src/shuttle-bathhouse.test.ts` — PASS
- `pnpm --filter @arcward/tool-models typecheck` — PASS
- `pnpm --filter @arcward/tool-models test` — PASS (including `src/shuttle-bathhouse.test.ts` 4/4)
- `node tools/check/src/cli.ts` — PASS (`15/15` checks)
