# 2026-12-09 — `seastack-signal-arch` & `cenote-water-sanctuary` Procedural 3D Model Generators

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-seastack-cenote`
- **Scope:** Strictly `tools/models/generate/{seastack-signal-arch,cenote-water-sanctuary,seastack-cenote.test}.ts` + this log file (zero edits to `assets/models/**`, existing generators/tests, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/seastack-signal-arch.ts` (`ModelKind = 'station'`):**
   - Coastal headland stone-arch signal tower pairing with `sea-stacks-v1` (`~10.4 × 14.4 × 9.4 m`, `min.y === 0`, `x = 0` symmetric, `+z` cantilevered foghorn gallery & bronze parabolic foghorn bell).
   - Twin sea-battered granite piers (`x = ±3.45 m`) grounded on flared cutwater footings with tide-line basalt collars & bronze mooring rings, bridged by a 9-voussoir stone arch span leaving an open sea passage underneath, elevated bridge deck & crenellated sea-wall parapets, twin flanking storm-signal halyard masts, double-walled flared bronze parabolic foghorn bell aiming seaward (`+z`), central coastal watch-tower drum, translucent `glass` Fresnel beacon cupola (28-sided glass drum + 24-sided glass crown dome + 8 radially offset bronze mullions + 8 cupola dome ribs + internal prism core), and summit wind-vane finial reaching exact `y = 14.40 m`.
   - **Metrics:** `18,276` verts, `lodTris = [6092, 5000, 1000]` (`<= 6,500`), `512,576 B` compiled GLB (`<= 1 MiB`), `sha256 = b93b66a007e8…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/cenote-water-sanctuary.ts` (`ModelKind = 'ruin'`):**
   - Stepped limestone cenote-rim sanctuary pairing with `limestone-cenotes-v1` (`~9.6 × 10.8 × 11.2 m`, `min.y === 0`, `x = 0` symmetric, `+z` ceremonial stepped causeway).
   - 4-tier stepped terraced limestone plinth grounded flush on `y = 0.000 m` with 4 corner karst buttresses and recessed translucent `glass` cenote mirror-pool altar basin, projecting `+z` 6-step ceremonial causeway flanked by twin stepped balustrade walls, portal stelae & offering bowls, 4 tall carved stepped monolith pillars at `(±2.42, ±2.42)` with inlaid glyph medallions, 4-way limestone entablature with 4 diagonal bronze rainwater overflow spouts & suspended offering ring, inverted faceted translucent `glass` rainwater-basin roof canopy with 8 bronze tie ribs and upper skylight cupola, and zenith rainfall-collector spire finial reaching exact `y = 10.80 m`.
   - **Metrics:** `11,352` verts, `lodTris = [3784, 3000, 600]` (`<= 6,500`), `318,156 B` compiled GLB (`<= 1 MiB`), `sha256 = 0bcada2d1350…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/seastack-cenote.test.ts`:**
   - Verifies 2-manifold closed CCW outward geometry (`0` open/non-manifold/degenerate edges), `min.y === 0`, exact height, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` round-trip within `MODEL_LIMITS`, `lodTris[0] <= 6,500`, strictly decreasing 3-tier LODs, and byte-exact SHA-256 determinism.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{seastack-signal-arch,cenote-water-sanctuary,seastack-cenote.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`30/30` files, `207/207` tests, `7.58 s`)
- `node tools/check/src/cli.ts`: PASS (`16/16`)
