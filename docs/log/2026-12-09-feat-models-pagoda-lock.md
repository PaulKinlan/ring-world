# Session Log: Procedural `pagoda-belvedere` & `tidal-lock-gate` Generators

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-pagoda-lock`

## Summary

Added two closed 2-manifold, CCW outward-wound, byte-deterministic procedural 3D model generators strictly inside `tools/models/generate/`, plus dedicated topology/LOD/GLB verification tests in `tools/models/src/pagoda-lock.test.ts`:

1. **`tools/models/generate/pagoda-belvedere.ts`** (`ModelKind = 'ruin'`):
   - **Cliff-Edge Multi-Tiered Pagoda Belvedere** (`6.6 m × 11.4 m × 7.6 m`): stepped octagonal carved stone plinth grounded flush on `y = 0` with projecting `+z` cantilevered scenic vista deck, stone corbel piers & timber balustrade, 3 progressively tapering octagonal pavilion stories with 8 fluted corner columns per tier, wrap-around balcony balustrades, dramatic sweeping upturned cantilevered pagoda eaves, and a crowning translucent `glass` zenith lantern chamber & bronze spire finial reaching exact `y = 11.40 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).
2. **`tools/models/generate/tidal-lock-gate.ts`** (`ModelKind = 'station'`):
   - **Monumental Canal & Harbor Tidal Lock Gate Gantry** (`11.6 m × 9.2 m × 10.4 m`): twin massive stepped stone masonry lock-chamber buttress walls grounded flush on `y = 0` framing a `6.4 m` central `+z` water channel with shimmering `glass` recessed sill, twin angled V-chevron alloy miter lock gate leaves reinforced with horizontal box-ribs & hydraulic rams, twin steel portal gantry towers supporting an 8-bay overhead Warren steel truss maintenance footbridge, and an elevated 36-sided panoramic `glass` lock-master operator control cab crowned by a signal mast reaching exact `y = 9.20 m`.
   - Materials: `['primary', 'secondary', 'accent', 'metal', 'trim', 'stone', 'glass']` (all valid `MODEL_BASE_MATERIALS`).

## Measurements

| Model | Kind | Vertices | LOD Triangles (`[LOD0, LOD1, LOD2]`) | GLB Size | Manifold Check | Determinism |
| --- | --- | ---: | --- | ---: | --- | --- |
| `pagoda-belvedere` | `ruin` | `6,898` | `[5056, 3000, 600]` | `218,884 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |
| `tidal-lock-gate` | `station` | `5,949` | `[5760, 5000, 1000]` | `214,732 B` | `0` open / `0` non-manifold / `0` degenerate, `+vol` | Byte-identical SHA-256 |

## Verification

- `pnpm exec biome check tools/models/generate/pagoda-belvedere.ts tools/models/generate/tidal-lock-gate.ts tools/models/src/pagoda-lock.test.ts` — PASS
- `pnpm --filter @arcward/tool-models typecheck` — PASS
- `pnpm --filter @arcward/tool-models test` — PASS (`20/20` files, `167/167` tests in `10.77 s`, including `src/pagoda-lock.test.ts` `4/4`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks incl. `test-hygiene`)
