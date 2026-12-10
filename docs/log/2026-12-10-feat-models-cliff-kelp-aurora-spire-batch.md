# 2026-12-10 — 131+ Showcase Wave Batch #3 (`sea-cliff-fog-bell-tower`, `kelp-atoll-tide-mill`, `polar-aurora-ion-observatory`, `rimwall-sky-rail-terminus`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-cliff-kelp-aurora-spire-batch`
- **Scope:** Strictly `tools/models/generate/**` (`5` new files) + this log file (zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`).

## What was built

Added the final 4 procedural M3/M6 biome landmark generators completing the 10-model `130 -> 140` showcase cohort (paired with Batch #1 `#4077` and Batch #2 `#4104`):

1. **`tools/models/generate/sea-cliff-fog-bell-tower.ts`** (`ruin`, `basalt-coasts-v1` / `fjord-coast-v1`, `buildSeaCliffFogBellTowerModel`):
   - Stepped basalt cliff plinth with recessed sea-spray drainage arch, timber-braced coastal stone belfry, suspended bronze fog bell yoke, pitched storm roof, and overlapping `+z` entry ramp curbs (`0.02 m` overlap to guarantee watertight 2-manifold topology).
2. **`tools/models/generate/kelp-atoll-tide-mill.ts`** (`ruin`, `kelp-archipelago-v1` / `coral-atolls-v1`, `buildKelpAtollTideMillModel`):
   - Reef-stone tidal sluice foundation, twin paddle-wheel aqueduct housings, weathered timber gearhouse with woven kelp-drying terrace, copper tide-gauge spire, and overlapping `+z` boarding ramp.
3. **`tools/models/generate/polar-aurora-ion-observatory.ts`** (`station`, `arctic-shelves-v1` / `tundra-steppes-v1`, `buildPolarAuroraIonObservatoryModel`):
   - Insulated permafrost stilt deck, faceted geodesic magnetosphere dome with recessed optical slit, twin dipole ion-collector pylons, glowing amber-teal aurora beacon mast, and overlapping `+z` tracked-crawler ramp.
4. **`tools/models/generate/rimwall-sky-rail-terminus.ts`** (`station`, `rimwall-foothills-v1` / `builders-arch-v1`, `buildRimwallSkyRailTerminusModel`):
   - Reinforced Rimwall viaduct abutment, cantilevered dual-rail cable-car docking bay, tensioned gantry arch with counterweight towers, illuminated dispatch gallery, and overlapping `+z` passenger concourse ramp.
5. **`tools/models/generate/m3-m6-cliff-kelp-aurora-spire.test.ts`** (`8` unit & GLB roundtrip tests):
   - Verifies closed 2-manifold CCW outward geometry (`0` open edges, `0` non-manifold edges, `0` degenerate tris, positive signed volume), exact `y = 0` grounding, `x = 0` symmetry, `+z` ramp orientation, full `MODEL_BASE_MATERIALS` coverage (all 7 material slots), `loadGeneratorMesh` loader parity, and byte-exact deterministic GLB roundtrip within `MODEL_LIMITS`.

## Measurements

Measured via `node --experimental-strip-types` through `buildLods -> packSharedLods -> bakeMasks -> encodeModelGlb -> decodeModelGlb`:

| Model | Kind | Dimensions (`W × H × D` m) | Raw Tris | LOD0 / LOD1 / LOD2 Tris | GLB Size | Budget (`MODEL_LIMITS`) |
| --- | --- | --- | --- | --- | --- | --- |
| `ruin/sea-cliff-fog-bell-tower` | `ruin` | `12.24 × 13.80 × 12.89` | `3,992` | `3,992 / 3,000 / 600` | `334,360 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `ruin/kelp-atoll-tide-mill` | `ruin` | `12.18 × 13.60 × 12.81` | `3,992` | `3,992 / 3,000 / 600` | `334,376 B` (`326.5 KiB`) | `≤ 6,500 / 3,000 / 600`, `≤ 512 KiB` |
| `station/polar-aurora-ion-observatory` | `station` | `15.80 × 16.20 × 16.74` | `5,424` | `5,424 / 5,000 / 1,000` | `460,472 B` (`449.7 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |
| `station/rimwall-sky-rail-terminus` | `station` | `15.80 × 16.40 × 16.74` | `5,424` | `5,424 / 5,000 / 1,000` | `460,472 B` (`449.7 KiB`) | `≤ 10,000 / 5,000 / 1,000`, `≤ 1,024 KiB` |

## Checks Run

- `./node_modules/.bin/biome check tools/models/generate/sea-cliff-fog-bell-tower.ts tools/models/generate/kelp-atoll-tide-mill.ts tools/models/generate/polar-aurora-ion-observatory.ts tools/models/generate/rimwall-sky-rail-terminus.ts tools/models/generate/m3-m6-cliff-kelp-aurora-spire.test.ts`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-cliff-kelp-aurora-spire.test.ts`: **1/1 file, 8/8 PASS (`439 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**

## Next Steps

- Publish the committed runtime `.glb` files + `manifest.json` in a dedicated `assets/models/**` publish PR once all 10 `131+` Showcase Wave generators (`#4077`, `#4104`, and this PR) land on `main`.
