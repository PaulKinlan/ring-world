# 2026-12-10 — 111+ Showcase Wave Batch #3: Salt Flat Solar Heliostat, Mangrove Canopy Skybridge Pylon, Alpine Glacier Weather Cairn & Starlight Rimwall Signal Beacon

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-heliostat-skybridge-cairn-rimwall-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Completes the 10-model `110 -> 120` generator cohort ahead of the atomic `110 -> 120` live committed GLB publish PR.

## What was built

Four pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/doorways along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/salt-flat-solar-heliostat.ts`** (`ModelKind = 'ruin'`, `buildSaltFlatSolarHeliostatModel`, `salt-flats-v1`):
   - Crystalline evaporite solar collector & optical gimbal spire with grounded hexagonal plinth, `+z` surveyor approach ramp with twin alignment markers, elevated vertical XY-plane parabolic solar collector torus + glass mirror core, radial tension struts, twin secondary mirror vane pylons, and focal receiver apex at `y = 13.60 m`.
2. **`tools/models/generate/mangrove-canopy-skybridge-pylon.ts`** (`ModelKind = 'station'`, `buildMangroveCanopySkybridgePylonModel`, `mangrove-deltas-v1`):
   - Elevated root-buttressed canopy suspension bridge terminal with grounded silt-anchor pilings, 8 splayed mangrove-root buttress struts, `+z` canoe ramp & boardwalk landing with twin reed-lantern buoys, circular tidal deck with dual guardrail tori, panoramic glass conservatory, twin `+/-x` suspension towers with halo rings, and crowning canopy wayfinder spire at `y = 15.00 m`.
3. **`tools/models/generate/alpine-glacier-weather-cairn.ts`** (`ModelKind = 'ruin'`, `buildAlpineGlacierWeatherCairnModel`, `alpine-glaciers-v1`):
   - High-altitude stacked drystone meteorological cairn & ice-core barometer spire with grounded octagonal moraine plinth, 8 radial ice-breaker buttresses, `+z` leeward snow ramp & storm doorway with twin ice-prism markers, faceted crystalline ice-core barometer encircled by 3 horizontal barometric halo tori + central vertical anemometer ring, twin `+/-x` guy-anchored wind-vane pylons, and auroral weather spire at `y = 12.80 m`.
4. **`tools/models/generate/starlight-rimwall-signal-beacon.ts`** (`ModelKind = 'station'`, `buildStarlightRimwallSignalBeaconModel`, `rimwall-foothills-v1`):
   - High-altitude rimwall navigation relay & deep-space optical beacon with grounded octagonal anchor bastion, 8 raking fortress buttresses, `+z` supply airlock ramp & landing pad with twin docking pylons, elevated telemetry rotunda with dual catwalk guardrail tori + panoramic glass observation gallery, twin `+/-x` outrigger relay-dish towers with vertical XY-plane parabolic dish tori, 3 concentric upper harmonic signal tori, starlight lantern core, and pulse emitter spire at `y = 16.20 m`.
5. **`tools/models/generate/m3-m6-heliostat-skybridge-cairn-rimwall.test.ts`**:
   - 8 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `salt-flat-solar-heliostat` | `ruin` | `11.70 × 13.60 × 13.17 m` | `0.0000` / `-5.62..+7.55` | `3572 / 3000 / 600` | `12000 / 3000 / 600` | `301,616 B` (`28.8%`) |
| `mangrove-canopy-skybridge-pylon` | `station` | `15.32 × 15.00 × 15.79 m` | `0.0000` / `-6.24..+9.55` | `5204 / 5000 / 1000` | `20000 / 5000 / 1000` | `443,296 B` (`42.3%`) |
| `alpine-glacier-weather-cairn` | `ruin` | `11.72 × 12.80 × 12.11 m` | `0.0000` / `-5.36..+6.75` | `4024 / 3000 / 600` | `12000 / 3000 / 600` | `336,860 B` (`32.1%`) |
| `starlight-rimwall-signal-beacon` | `station` | `15.58 × 16.20 × 16.36 m` | `0.0000` / `-7.11..+9.25` | `5504 / 5000 / 1000` | `20000 / 5000 / 1000` | `466,700 B` (`44.5%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-heliostat-skybridge-cairn-rimwall.test.ts` — **8/8 PASS** (`476 ms`)
- `./node_modules/.bin/biome check` on all 5 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
