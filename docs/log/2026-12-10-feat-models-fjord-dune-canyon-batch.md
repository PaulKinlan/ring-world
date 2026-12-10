# 2026-12-10 — 131+ Showcase Wave Batch #1: Iceberg Fjord Sonar Buoy, Red Dune Solar Still & Badlands Canyon Sky Tram

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-fjord-dune-canyon-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Kicks off the `131 -> 140` Showcase Wave generator cohort.

## What was built

Three pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/slips along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/iceberg-fjord-sonar-buoy.ts`** (`ModelKind = 'ruin'`, `buildIcebergFjordSonarBuoyModel`, `glacial-fjords-v1` / `arctic-shelves-v1`):
   - Moored glacial-channel acoustic sonar beacon & ice-drift marker spire with icebreaker octagonal stone caisson, `+z` dinghy slip & channel flashers, hydrophone drum with blue-ice sonar core, 3 acoustic baffle halo tori + vertical gimbal ring, twin `+/-x` ice-drift sensor masts, and polar beacon spire at `y = 13.80 m`.
2. **`tools/models/generate/red-dune-solar-still.ts`** (`ModelKind = 'ruin'`, `buildRedDuneSolarStillModel`, `desert-dunes-v1` / `red-badlands-v1`):
   - Passive atmospheric condensation dome & terracotta dew-collector shrine with red-sandstone dune-anchor plinth, `+z` nomad watering ramp & solar-prism cairns, terracotta evaporator drum with solar-still glass core, 3 dew-mesh halo tori + vertical collector ring, twin `+/-x` radiative night-cooling fin masts, and oasis marker apex at `y = 13.40 m`.
3. **`tools/models/generate/badlands-canyon-sky-tram.ts`** (`ModelKind = 'station'`, `buildBadlandsCanyonSkyTramModel`, `mesa-buttes-v1` / `limestone-canyons-v1`):
   - Cliff-anchored aerial cableway boarding station, twin pulley-wheel gantry towers & signal spire with red-rock cliff anchor bastion, `+z` passenger concourse ramp & dispatch pylons, control house with canyon-vista glass gallery & dual platform guardrails, twin `+/-x` bullwheel sheave gantry towers, 3-ring traction flywheel crown, and canyon relay spire at `y = 16.00 m`.
4. **`tools/models/generate/m3-m6-fjord-dune-canyon.test.ts`**:
   - 6 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `iceberg-fjord-sonar-buoy` | `ruin` | `12.24 × 13.80 × 12.89 m` | `0.0000` / `-5.64..+7.25` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,360 B` (`31.9%`) |
| `red-dune-solar-still` | `ruin` | `12.10 × 13.40 × 12.74 m` | `0.0000` / `-5.59..+7.15` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,376 B` (`31.9%`) |
| `badlands-canyon-sky-tram` | `station` | `15.76 × 16.00 × 16.74 m` | `0.0000` / `-7.09..+9.65` | `5424 / 5000 / 1000` | `20000 / 5000 / 1000` | `460,456 B` (`43.9%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-fjord-dune-canyon.test.ts` — **6/6 PASS** (`350 ms`)
- `./node_modules/.bin/biome check` on all 4 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
