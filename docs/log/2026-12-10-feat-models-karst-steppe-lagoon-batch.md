# 2026-12-10 — 121+ Showcase Wave Batch #2: Karst Limestone Echo Spire, Steppe Windbreak Caravan Beacon & Coral Lagoon Kelp Harvester

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-karst-steppe-lagoon-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Advances the `121 -> 130` Showcase Wave generator cohort (`6/10` built).

## What was built

Three pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/docks along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/karst-limestone-echo-spire.ts`** (`ModelKind = 'ruin'`, `buildKarstLimestoneEchoSpireModel`, `karst-towers-v1` / `limestone-canyons-v1`):
   - Perforated limestone karst acoustic belltower & echo-dish shrine with stepped travertine plinth, 8 radial stalagmite buttresses, `+z` pilgrim stair-ramp & chime-lantern pillars, tapered karst belfry drum with quartz resonator core, 3 harmonic bell-rings + vertical echo-dish ring, twin `+/-x` limestone harmonic needle pylons with vertical tuning rings, and chime spire at `y = 13.80 m`.
2. **`tools/models/generate/steppe-windbreak-caravan-beacon.ts`** (`ModelKind = 'station'`, `buildSteppeWindbreakCaravanBeaconModel`, `grassland-steppes-v1` / `obsidian-steppes-v1`):
   - Nomadic steppe overland convoy shelter, wind-sail mast & optical horizon relay with wind-baffled octagonal foundation, 8 splayed turf-berm buttresses, `+z` caravan wagon ramp & tether-post beacons, nomad hearth pavilion with glass clerestory & dual wind-vane guardrails, twin `+/-x` wind-sail anemometer masts with vertical sail-collector rings, 3-ring horizon relay crown, and beacon spire at `y = 15.80 m`.
3. **`tools/models/generate/coral-lagoon-kelp-harvester.ts`** (`ModelKind = 'station'`, `buildCoralLagoonKelpHarvesterModel`, `coral-atolls-v1` / `kelp-archipelago-v1`):
   - Floating-caisson marine mariculture dock, twin kelp-winch gantries & tide-monitor lantern with hexagonal reef-caisson footing, 8 splayed marine piling legs, `+z` pontoon dock & boat-slip ramp with channel navigation buoys, circular sorting deck with dual guardrails & glass marine-biology dome, twin `+/-x` kelp-winch gantry towers with vertical drying-reel rings, 3-ring tidal anemometer crown, and harbour lantern spire at `y = 15.20 m`.
4. **`tools/models/generate/m3-m6-karst-steppe-lagoon.test.ts`**:
   - 6 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `karst-limestone-echo-spire` | `ruin` | `12.24 × 13.80 × 12.89 m` | `0.0000` / `-5.64..+7.25` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,360 B` (`31.9%`) |
| `steppe-windbreak-caravan-beacon` | `station` | `15.72 × 15.80 × 16.59 m` | `0.0000` / `-7.09..+9.50` | `5424 / 5000 / 1000` | `20000 / 5000 / 1000` | `460,460 B` (`43.9%`) |
| `coral-lagoon-kelp-harvester` | `station` | `15.58 × 15.20 × 16.34 m` | `0.0000` / `-6.94..+9.40` | `5584 / 5000 / 1000` | `20000 / 5000 / 1000` | `472,952 B` (`45.1%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-karst-steppe-lagoon.test.ts` — **6/6 PASS** (`397 ms`)
- `./node_modules/.bin/biome check` on all 4 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
