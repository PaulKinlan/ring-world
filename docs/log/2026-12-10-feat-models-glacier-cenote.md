# 2026-12-10 — Procedural 3D generators: `glacier-ice-observatory` (M3/M6) & `karst-cenote-sanctuary` (M3/M4)

- **Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-glacier-cenote`
- **Scope:** Additive procedural 3D generator pair in `tools/models/generate/**` (zero edits to `assets/models/**`, `packages/core`, or existing generators/tests).

## What was built

1. **`tools/models/generate/glacier-ice-observatory.ts`** (`ModelKind = 'station'`, `~12.2 × 13.4 × 13.8 m`):
   - M3/M6 Polar Glacier Cryo-Observatory designed for `glacial-icecap-v1` polar research & lidar stations.
   - Features 4 heavy splayed hexagonal granite ice-piers and a stepped hexagonal cryo-foundation grounded flush on `y = 0`, a projecting `+z` heated sled-docking ramp, pressurized airlock porch, and twin polar beacon bollards (`maxZ > |minZ|`), an insulated cryo-observatory rotunda wrapped by a panoramic `glass` instrument gallery and angled exterior alloy ice-shield struts, a faceted crystal skylight cupola encircled by quadruple alloy cryo-lidar collar tori and zenith lidar turret, and twin bilaterally symmetric alloy meteorological masts (`+/-x`) with wind/ice sensor halo tori, anemometer cross-booms, tension braces, and polar strobe finials (`y = 13.40 m`).
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
2. **`tools/models/generate/karst-cenote-sanctuary.ts`** (`ModelKind = 'ruin'`, `~10.2 × 13.8 × 11.4 m`):
   - M3/M4 Limestone Cenote Water-Shrine designed for `limestone-cenotes-v1` sacred karst spring sanctuaries.
   - Features 4 concentric stepped travertine terraces grounded flush on `y = 0` enclosing a recessed central cenote spring basin with a translucent `glass` water mirror disc and a projecting `+z` ceremonial causeway pier, steps, and twin lantern shrines (`maxZ > |minZ|`), 4 bilaterally symmetric carved karst limestone corner piers linked by 4 sweeping parabolic sanctuary arches with flying buttresses, a central bronze water-clock (`clepsydra`) spire alternating stepped bronze reservoir bowls with translucent `glass` water-column chambers, triple bronze tidal-hour calibration tori plus an X-axis-tilted lunar-tide gimbal ring, and a luminous crystal siphon finial framed by 4 tide-gauge needles (`y = 13.80 m`).
   - Uses all 7 valid semantic base material slots (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`) with `Uint8Array` `materialIds`.
3. **`tools/models/generate/m3-m6-glacier-cenote.test.ts`**:
   - Verifies directed-edge closed 2-manifold CCW outward topology (`0` open/non-manifold/degenerate edges, positive signed volume), `min.y === 0`, `x = 0` bilateral symmetry, `+z` approach alignment, all 7 semantic `MODEL_BASE_MATERIALS`, and deterministic `loadGeneratorMesh -> buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb` SHA-256 compilation within `MODEL_LIMITS`.

## Verification & Measurements

| Model | Kind | Verts | `lodTris` `[L0, L1, L2]` | GLB Size | SHA-256 (12) | Manifold Check |
| --- | --- | ---: | --- | ---: | --- | --- |
| `glacier-ice-observatory` | `station` | `17,184` | `[5728, 5000, 1000]` | `484,172 B` | `4b578eb614b5` | `0` open / `0` non-manifold / `0` degenerate |
| `karst-cenote-sanctuary` | `ruin` | `14,064` | `[4688, 3000, 600]` | `388,664 B` | `31b60612c123` | `0` open / `0` non-manifold / `0` degenerate |

Checks run:
- `pnpm --filter @arcward/tool-models exec vitest run generate/m3-m6-glacier-cenote.test.ts` — **4/4 PASS**
- `pnpm exec biome check` on all new files — **PASS**
- `pnpm exec tsc -p tools/models/tsconfig.json --noEmit` — **PASS**
- `node tools/check/src/cli.ts` — **17/17 PASS**
