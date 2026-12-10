# 2026-12-10 — 121+ Showcase Wave Batch #3: Geyser Basin Steam Condenser, Savanna Acacia Lookout Mast, Cloud Canopy Aerostat Mooring & Zenith Arch Chronometer Dome

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-geyser-savanna-canopy-zenith-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Completes the 10-model `120 -> 130` Showcase Wave generator cohort.

## What was built

Four pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/stairs along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/geyser-basin-steam-condenser.ts`** (`ModelKind = 'ruin'`, `buildGeyserBasinSteamCondenserModel`, `geothermal-basins-v1` / `volcanic-arcs-v1`):
   - Terraced sinter-cone geothermal steam condenser & mineral-spring collector spire with `+z` mineral boardwalk ramp, thermal pressure glass core, 3 cooling-fin halo tori + vertical steam-loop torus, twin `+/-x` pressure-relief chimney stacks, and vent stack apex at `y = 13.60 m`.
2. **`tools/models/generate/savanna-acacia-lookout-mast.ts`** (`ModelKind = 'ruin'`, `buildSavannaAcaciaLookoutMastModel`, `savanna-plains-v1` / `mesa-buttes-v1`):
   - Canopy-height woven-timber & bronze wildfire watchtower & sun-dial heliograph with laterite-sandstone kopje plinth, `+z` ranger stair-ramp & fire-watch braziers, flat-crowned canopy shade rings + meridian ring, twin `+/-x` wind-vane signal masts, and optical beacon apex at `y = 14.00 m`.
3. **`tools/models/generate/cloud-canopy-aerostat-mooring.ts`** (`ModelKind = 'station'`, `buildCloudCanopyAerostatMooringModel`, `cloud-forests-v1` / `tepui-plateaus-v1`):
   - High-altitude montane airship mooring mast, suspended boarding ring & weather deck with sandstone plateau bastion, `+z` boarding ramp & wind-sock beacons, dual boarding-ring guardrails, twin `+/-x` guy-line winch towers with vertical mooring guide rings, 3-ring dirigible nose-cone docking crown, and mooring spire at `y = 16.40 m`.
4. **`tools/models/generate/zenith-arch-chronometer-dome.ts`** (`ModelKind = 'station'`, `buildZenithArchChronometerDomeModel`, `builders-arch-v1` / `oneill-banded-v1`):
   - Monumental astronomical ring-transit observatory & harmonic celestial armillary dome with marble-and-basalt transit plinth, `+z` ceremonial astronomer stair-ramp & solstice obelisks, ecliptic catwalk guardrails, twin `+/-x` vernier sighting towers with vertical armillary quadrant rings, 3-ring celestial armillary crown, and gnomon spire at `y = 16.00 m`.
5. **`tools/models/generate/m3-m6-geyser-savanna-canopy-zenith.test.ts`**:
   - 8 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `geyser-basin-steam-condenser` | `ruin` | `12.18 × 13.60 × 12.81 m` | `0.0000` / `-5.61..+7.20` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,376 B` (`31.9%`) |
| `savanna-acacia-lookout-mast` | `ruin` | `12.26 × 14.00 × 12.97 m` | `0.0000` / `-5.67..+7.30` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,360 B` (`31.9%`) |
| `cloud-canopy-aerostat-mooring` | `station` | `15.76 × 16.40 × 16.69 m` | `0.0000` / `-7.09..+9.60` | `5424 / 5000 / 1000` | `20000 / 5000 / 1000` | `460,472 B` (`43.9%`) |
| `zenith-arch-chronometer-dome` | `station` | `15.72 × 16.00 × 16.64 m` | `0.0000` / `-7.09..+9.55` | `5424 / 5000 / 1000` | `20000 / 5000 / 1000` | `460,456 B` (`43.9%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-geyser-savanna-canopy-zenith.test.ts` — **8/8 PASS** (`474 ms`)
- `./node_modules/.bin/biome check` on all 5 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
