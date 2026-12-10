# 2026-12-10 — 141+ Showcase Wave Batch #2 (`obsidian-fissure-prism-altar`, `mangrove-estuary-hydro-tower`, `alpine-thermal-gondola-hub`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-obsidian-mangrove-gondola-batch`
- **Scope:** Strictly `tools/models/generate/**` (`4` new files) + this log file (zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`).

## What was built

Added the middle 3 procedural M3/M6 biome landmark generators advancing the `140 -> 150` showcase wave (paired with Batch #1 `#4157`):

1. **`tools/models/generate/obsidian-fissure-prism-altar.ts`** (`ruin`, `obsidian-steppes-v1` / `volcanic-rifts-v1`, `buildObsidianFissurePrismAltarModel`):
   - Grounded obsidian-basalt fissure plinth (`y = 0.000 m`), 8 angled lava-dyke buttresses, faceted obsidian altar drum with volcanic-quartz prism core, triple bronze harmonic tori, twin basalt tuning monoliths, stepped volcanic-glass spire, and overlapping `+z` pilgrim ramp (`0.02 m` curb overlap).
2. **`tools/models/generate/mangrove-estuary-hydro-tower.ts`** (`station`, `mangrove-deltas-v1` / `coastal-estuaries-v1`, `buildMangroveEstuaryHydroTowerModel`):
   - Octagonal silt-anchor caisson foundation with 8 mangrove-root stilt struts, pressurized osmosis filter drum with water-clarity clerestory, triple copper desalination manifold tori, twin silt-settling standpipe towers with vertical aeration rings, hydro-control cupola, and overlapping `+z` planked skiff ramp.
3. **`tools/models/generate/alpine-thermal-gondola-hub.ts`** (`station`, `alpine-peaks-v1` / `glacial-valleys-v1`, `buildAlpineThermalGondolaHubModel`):
   - Granite avalanche-splitter base with 8 raked snow-shed buttresses, insulated dispatch rotunda with panoramic valley glazing, triple horizontal cable-sheave bullwheel tori, twin cableway counterweight towers with vertical sheaves, meteorology cupola + rescue beacon, and overlapping `+z` heated passenger concourse ramp.
4. **`tools/models/generate/m3-m6-obsidian-mangrove-gondola.test.ts`** (`6` unit & GLB roundtrip tests):
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `y = 0` grounding, `x = 0` symmetry, `+z` ramp orientation, full `MODEL_BASE_MATERIALS` coverage (all 7 material slots), `loadGeneratorMesh` loader parity, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Measurements

Measured via `node --experimental-strip-types` through `buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb`:

| Model | Kind | Dimensions (`W × H × D` m) | Raw Tris | LOD0 / LOD1 / LOD2 Tris | GLB Size | Budget (`MODEL_LIMITS`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ruin/obsidian-fissure-prism-altar` | `ruin` | `12.30 × 13.80 × 12.97` | `3,992` | `3,992 / 3,000 / 600` | `334,376 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `station/mangrove-estuary-hydro-tower` | `station` | `15.74 × 16.20 × 16.58` | `5,192` | `5,192 / 5,000 / 1,000` | `442,380 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |
| `station/alpine-thermal-gondola-hub` | `station` | `15.84 × 16.60 × 16.71` | `5,192` | `5,192 / 5,000 / 1,000` | `442,376 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |

## Checks Run

- `./node_modules/.bin/biome check tools/models/generate/obsidian-fissure-prism-altar.ts tools/models/generate/mangrove-estuary-hydro-tower.ts tools/models/generate/alpine-thermal-gondola-hub.ts tools/models/generate/m3-m6-obsidian-mangrove-gondola.test.ts`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-obsidian-mangrove-gondola.test.ts`: **1/1 file, 6/6 PASS (`495 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
