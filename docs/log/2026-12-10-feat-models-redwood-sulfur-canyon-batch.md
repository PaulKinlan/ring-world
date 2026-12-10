# 2026-12-10 — 151+ Showcase Wave Batch #1 (`redwood-canopy-listening-shrine`, `sulfur-vent-mineral-refinery`, `canyon-rim-glide-beacon`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-redwood-sulfur-canyon-batch`
- **Scope:** Strictly `tools/models/generate/**` (`4` new files) + this log file (zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`).

## What was built

Added the opening 3 procedural M3/M6 biome landmark generators for the `150 -> 160` showcase wave:

1. **`tools/models/generate/redwood-canopy-listening-shrine.ts`** (`ruin`, `redwood-caldera-v1` / `cloud-forests-v1`, `buildRedwoodCanopyListeningShrineModel`):
   - Grounded mossy granite root-plinth (`y = 0.000 m`), 8 radial root-buttress piers, octagonal acoustic sounding chamber with dew-prism lantern core, triple bronze wind-chime halo tori, twin cedar wind-flute towers, canopy belfry cupola, and overlapping `+z` boardwalk ramp (`0.02 m` curb overlap).
2. **`tools/models/generate/sulfur-vent-mineral-refinery.ts`** (`station`, `volcanic-rifts-v1` / `sulfur-calderas-v1`, `buildSulfurVentMineralRefineryModel`):
   - Refractory basalt hearth plinth with 8 heat-shield piers, pressurized fractional-condensation drum with pressure-sight glazing, triple alloy heat-exchanger tori, twin sulfur-precipitator stacks with cooling-fin rings, scrubber cupola + venturi flare needle, and overlapping `+z` ore-cart loading ramp.
3. **`tools/models/generate/canyon-rim-glide-beacon.ts`** (`station`, `badlands-hoodoos-v1` / `mesa-buttes-v1`, `buildCanyonRimGlideBeaconModel`):
   - Carved red-sandstone mesa bastion with 8 wind-anchor piers, thermal-telemetry flight rotunda with canyon-watch clerestory, triple copper anemometer tori, twin updraft-sensor pylons with wind-vane hoops, glider-dispatch cupola, and overlapping `+z` glider-launch apron ramp.
4. **`tools/models/generate/m3-m6-redwood-sulfur-canyon.test.ts`** (`6` unit & GLB roundtrip tests):
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `y = 0` grounding, `x = 0` symmetry, `+z` ramp orientation, full `MODEL_BASE_MATERIALS` coverage (all 7 material slots), `loadGeneratorMesh` loader parity, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Measurements

Measured via `node --experimental-strip-types` through `buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb`:

| Model | Kind | Dimensions (`W × H × D` m) | Raw Tris | LOD0 / LOD1 / LOD2 Tris | GLB Size | Budget (`MODEL_LIMITS`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ruin/redwood-canopy-listening-shrine` | `ruin` | `12.26 × 13.60 × 12.93` | `3,992` | `3,992 / 3,000 / 600` | `334,376 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `station/sulfur-vent-mineral-refinery` | `station` | `15.74 × 16.40 × 16.60` | `5,192` | `5,192 / 5,000 / 1,000` | `442,376 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |
| `station/canyon-rim-glide-beacon` | `station` | `15.84 × 16.60 × 16.71` | `5,192` | `5,192 / 5,000 / 1,000` | `442,376 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |

## Checks Run

- `./node_modules/.bin/biome check tools/models/generate/redwood-canopy-listening-shrine.ts tools/models/generate/sulfur-vent-mineral-refinery.ts tools/models/generate/canyon-rim-glide-beacon.ts tools/models/generate/m3-m6-redwood-sulfur-canyon.test.ts`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-redwood-sulfur-canyon.test.ts`: **1/1 file, 6/6 PASS (`423 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
