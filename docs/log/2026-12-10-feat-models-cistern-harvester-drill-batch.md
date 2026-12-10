# 2026-12-10 — 141+ Showcase Wave Batch #1 (`sunken-arch-cistern-well`, `stratosphere-cloud-harvester`, `subglacial-core-drill-rig`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-cistern-harvester-drill-batch`
- **Scope:** Strictly `tools/models/generate/**` (`4` new files) + this log file (zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`).

## What was built

Added the opening 3 procedural M3/M6 biome landmark generators for the `140 -> 150` showcase wave:

1. **`tools/models/generate/sunken-arch-cistern-well.ts`** (`ruin`, `oasis-dunes-v1` / `karst-sinks-v1`, `buildSunkenArchCisternWellModel`):
   - Grounded stepped limestone cistern rim (`y = 0.000 m`), 8 radial masonry piers, recessed octagonal vaulted well gallery with aquifer skylight prism, triple bronze plumb-line tori, twin counterweighted bucket-winch pylons, tiered cistern cupola, and overlapping `+z` water-bearer ramp (`0.02 m` curb overlap).
2. **`tools/models/generate/stratosphere-cloud-harvester.ts`** (`station`, `cloud-forests-v1` / `alpine-peaks-v1`, `buildStratosphereCloudHarvesterModel`):
   - Octagonal ridge anchor plinth, pressurized dew-condenser core with vapor-gallery clerestory, triple copper drip-manifold tori, twin radial mist-sieve collector masts with stacked vertical mesh rings, atmospheric telemetry cupola + barometer lantern, and overlapping `+z` cable-bridge ramp.
3. **`tools/models/generate/subglacial-core-drill-rig.ts`** (`station`, `glacial-valleys-v1` / `arctic-shelves-v1`, `buildSubglacialCoreDrillRigModel`):
   - Cryo-steel anchor slab with 8 ice-spike outriggers, insulated telemetry cabin with bore-inspection clerestory, triple thermal-melt circulation tori, twin thermal-melt accumulator tanks with vertical cryo-coil rings, stepped cryogenic derrick crown, and overlapping `+z` heated sled ramp.
4. **`tools/models/generate/m3-m6-cistern-harvester-drill.test.ts`** (`6` unit & GLB roundtrip tests):
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `y = 0` grounding, `x = 0` symmetry, `+z` ramp orientation, full `MODEL_BASE_MATERIALS` coverage (all 7 material slots), `loadGeneratorMesh` loader parity, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Measurements

Measured via `node --experimental-strip-types` through `buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb`:

| Model | Kind | Dimensions (`W × H × D` m) | Raw Tris | LOD0 / LOD1 / LOD2 Tris | GLB Size | Budget (`MODEL_LIMITS`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ruin/sunken-arch-cistern-well` | `ruin` | `12.14 × 13.20 × 12.89` | `3,992` | `3,992 / 3,000 / 600` | `334,360 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `station/stratosphere-cloud-harvester` | `station` | `15.82 × 16.00 × 16.61` | `5,192` | `5,192 / 5,000 / 1,000` | `442,360 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |
| `station/subglacial-core-drill-rig` | `station` | `15.66 × 16.40 × 16.54` | `5,192` | `5,192 / 5,000 / 1,000` | `442,376 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |

## Checks Run

- `./node_modules/.bin/biome check tools/models/generate/sunken-arch-cistern-well.ts tools/models/generate/stratosphere-cloud-harvester.ts tools/models/generate/subglacial-core-drill-rig.ts tools/models/generate/m3-m6-cistern-harvester-drill.test.ts`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-cistern-harvester-drill.test.ts`: **1/1 file, 6/6 PASS (`368 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
