# 2026-12-09 — `aurora-sensor-array` & `delta-reed-pavilion` Procedural 3D Model Generators

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-aurora-delta`
- **Scope:** Strictly `tools/models/generate/{aurora-sensor-array,delta-reed-pavilion,aurora-delta.test}.ts` + this log file (zero edits to `assets/models/**`, existing generators/tests, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/aurora-sensor-array.ts` (`ModelKind = 'station'`):**
   - Cryo-insulated polar & ring-rim magnetosphere observatory designed for `glacial-icecap-v1`, `alpine-fjord-v1`, and `ring-v1` rim aurora vistas (`~10.4 × 14.6 × 10.2 m`, `min.y === 0`, `x = 0` symmetric, `+z` insulated airlock & entry stairs).
   - Stepped octagonal permafrost foundation plinth + 8 radial anchor piers, cryo-armored main module with 8 corner buttresses & rear cryogenic radiator fin banks, central translucent `glass` all-sky aurora camera cupola (20-sided panoramic glass drum + 18-sided hemispherical geodesic glass dome + 8 curved external bronze meridian ribs + internal optical lens turret), twin mirror-symmetric elevated parabolic magnetosphere dishes on port/starboard gimbal pedestals (`x = ±3.55 m`, double-walled closed-shell reflectors, perimeter trim tori, 3-strut feed tripods, emitter cones & counterweights), and a rear-central telemetry mast with twin magnetometer torus rings, 3 stacked dipole cross-arms, and summit aurora calibration beacon reaching exact `y = 14.60 m`.
   - **Metrics:** `19,248` verts, `lodTris = [6416, 5000, 1000]` (`<= 6,500` LOD0 budget), `537,852 B` compiled GLB (`<= 1 MiB`), `sha256 = 1bf105640566…`, `0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/delta-reed-pavilion.ts` (`ModelKind = 'ruin'`):**
   - Stilt-elevated river-delta ferry & watcher pavilion designed for `braided-delta-v1`, `archipelago-v1`, and `coral-atoll-v1` (`~9.4 × 10.4 × 10.8 m`, `min.y === 0`, `x = 0` symmetric, `+z` ferry mooring jetty & 6 descending steps).
   - 8 river-stone flood footings grounded flush on `y = 0.000 m`, 8 iron-banded timber flood pilings with symmetric diagonal X-bracing, terraced octagonal timber-and-stone boardwalk with rear delta windbreak screen, `+z` mooring jetty flanked by bronze mooring bollards with coiled rope tori and twin ferry-landing `glass` beacon lanterns, 8 octagonal pavilion columns, central octagonal translucent `glass` lantern shrine alcove with 8 radially offset mullions, two-tier flared curved reed-thatch eaves with swept upturned corners, corner hip fascia ribs, hanging wind-chime bells, and summit lotus-spire finial reaching exact `y = 10.40 m`.
   - **Metrics:** `18,228` verts, `lodTris = [6076, 3000, 600]` (`<= 6,500` LOD0 budget), `496,928 B` compiled GLB (`<= 1 MiB`), `sha256 = 9aceff071898…`, `0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/aurora-delta.test.ts`:**
   - Verifies 2-manifold closed CCW outward geometry (`0` open/non-manifold/degenerate edges), `min.y === 0`, exact height, `x = 0` symmetry, `+z` forward alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` round-trip within `MODEL_LIMITS`, `lodTris[0] <= 6,500`, strictly decreasing 3-tier LODs, and byte-exact SHA-256 determinism.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/aurora-sensor-array.ts tools/models/generate/delta-reed-pavilion.ts tools/models/generate/aurora-delta.test.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`28/28` files, `199/199` tests)
- `node tools/check/src/cli.ts`: PASS (`16/16`)
