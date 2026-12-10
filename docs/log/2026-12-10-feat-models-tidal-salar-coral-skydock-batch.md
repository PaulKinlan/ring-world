# 2026-12-10 — 141+ Showcase Wave Batch #3 (`tidal-basalt-tide-clock`, `salar-brine-evaporator-shrine`, `coral-reef-sonar-observatory`, `equatorial-ring-sky-dock`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-tidal-salar-coral-skydock-batch`
- **Scope:** Strictly `tools/models/generate/**` (`5` new files) + this log file (zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`).

## What was built

Added the final 4 procedural M3/M6 biome landmark generators completing the 10-model `140 -> 150` showcase cohort (paired with Batch #1 `#4157` and Batch #2 `b1163bb2`):

1. **`tools/models/generate/tidal-basalt-tide-clock.ts`** (`ruin`, `basalt-coasts-v1` / `fjord-coast-v1`, `buildTidalBasaltTideClockModel`):
   - Grounded basalt breakwater plinth (`y = 0.000 m`), 8 sea-wall buttresses, stone chronometer drum with sea-glass float column, triple bronze tidal-phase tori, twin wave-organ siphon pylons, stepped tide-bell cupola, and overlapping `+z` wave-stepped causeway ramp (`0.02 m` curb overlap).
2. **`tools/models/generate/salar-brine-evaporator-shrine.ts`** (`ruin`, `salt-flats-v1` / `desert-dunes-v1`, `buildSalarBrineEvaporatorShrineModel`):
   - Grounded salt-brick evaporation terrace, 8 crust-dyke piers, faceted crystalline condenser drum with salt-lens solar core, triple brass evaporator coil tori, twin brine-flume drying towers, stepped halite cupola, and overlapping `+z` salt-harvester ramp.
3. **`tools/models/generate/coral-reef-sonar-observatory.ts`** (`station`, `coral-atolls-v1` / `archipelago-v1`, `buildCoralReefSonarObservatoryModel`):
   - Coral-limestone reef caisson with 8 wave-breaker struts, acoustic research rotunda with reef-watch clerestory, triple titanium hydrophone-array tori, twin sonar transceiver pylons with vertical acoustic dishes, reef-telemetry cupola, and overlapping `+z` hydro-skiff docking ramp.
4. **`tools/models/generate/equatorial-ring-sky-dock.ts`** (`station`, `builders-arch-v1` / `rimwall-foothills-v1`, `buildEquatorialRingSkyDockModel`):
   - Monolithic sky-pad plinth with 8 shock-absorber struts, pressurized docking concourse with flight-control glazing, triple electromagnetic capture-ring tori, twin mooring-arm gantries with tether-winch rings, flight-control spire + homing mast, and overlapping `+z` cargo apron ramp.
5. **`tools/models/generate/m3-m6-tidal-salar-coral-skydock.test.ts`** (`8` unit & GLB roundtrip tests):
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `y = 0` grounding, `x = 0` symmetry, `+z` ramp orientation, full `MODEL_BASE_MATERIALS` coverage (all 7 material slots), `loadGeneratorMesh` loader parity, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Measurements

Measured via `node --experimental-strip-types` through `buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb`:

| Model | Kind | Dimensions (`W × H × D` m) | Raw Tris | LOD0 / LOD1 / LOD2 Tris | GLB Size | Budget (`MODEL_LIMITS`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ruin/tidal-basalt-tide-clock` | `ruin` | `12.26 × 13.60 × 12.93` | `3,992` | `3,992 / 3,000 / 600` | `334,376 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `ruin/salar-brine-evaporator-shrine` | `ruin` | `12.06 × 13.40 × 12.83` | `3,992` | `3,992 / 3,000 / 600` | `334,372 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `station/coral-reef-sonar-observatory` | `station` | `15.74 × 16.00 × 16.56` | `5,192` | `5,192 / 5,000 / 1,000` | `442,360 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |
| `station/equatorial-ring-sky-dock` | `station` | `15.84 × 16.80 × 16.76` | `5,192` | `5,192 / 5,000 / 1,000` | `442,376 B` (`432.0 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |

## Checks Run

- `./node_modules/.bin/biome check tools/models/generate/tidal-basalt-tide-clock.ts tools/models/generate/salar-brine-evaporator-shrine.ts tools/models/generate/coral-reef-sonar-observatory.ts tools/models/generate/equatorial-ring-sky-dock.ts tools/models/generate/m3-m6-tidal-salar-coral-skydock.test.ts`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-tidal-salar-coral-skydock.test.ts`: **1/1 file, 8/8 PASS (`474 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
