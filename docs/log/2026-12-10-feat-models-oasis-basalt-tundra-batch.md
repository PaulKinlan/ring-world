# 2026-12-10 — 121+ Showcase Wave Batch #1: Desert Oasis Qanat Wellhouse, Basalt Archipelago Wave Organ & Tundra Permafrost Seed Vault

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-oasis-basalt-tundra-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Kicks off the `121 -> 130` Showcase Wave generator cohort.

## What was built

Three pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/causeways along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/desert-oasis-qanat-wellhouse.ts`** (`ModelKind = 'ruin'`, `buildDesertOasisQanatWellhouseModel`, `desert-dunes-v1` / `oasis-basins-v1`):
   - Underground-aqueduct (qanat) windcatcher wellhouse & shaded cistern courtyard with terraced sandstone plinth, 8 sand-drift buttresses, `+z` water-drawer ramp & amphora-lantern bollards, octagonal shaded cistern arcade with turquoise glass aquifer core, 3 solar-baffle halo tori + vertical hygrometer ring, twin `+/-x` windcatcher (`badgir`) towers with vertical wind-louvre rings, and hygrometer spire at `y = 13.40 m`.
2. **`tools/models/generate/basalt-archipelago-wave-organ.ts`** (`ModelKind = 'station'`, `buildBasaltArchipelagoWaveOrganModel`, `basalt-coasts-v1` / `ocean-archipelago-v1`):
   - Tidal acoustic resonance station built into hexagonal columnar-basalt stacks with grounded sea-caisson, 8 surge-breaker piers, `+z` stone breakwater causeway & skiff landing ramp with twin bell-buoy beacons, elevated acoustic chamber with dual guardrail tori, panoramic glass conservatory, 12 symmetric graduated vertical organ pipes, twin `+/-x` tidal-siphon resonance towers with vertical harmonic horn rings, 3-ring tuning crown, and acoustic beacon spire at `y = 15.60 m`.
3. **`tools/models/generate/tundra-permafrost-seed-vault.ts`** (`ModelKind = 'station'`, `buildTundraPermafrostSeedVaultModel`, `tundra-steppes-v1` / `arctic-shelves-v1`):
   - Cryogenic botanical ark & biodiversity vault with armoured octagonal permafrost foundation, 8 snow-deflector buttresses, `+z` pressurized airlock tunnel & heated convoy ramp with twin amber frost-markers, faceted biodome clerestory encircled by dual exterior radiator-loop tori, twin `+/-x` heat-exchanger condenser towers with vertical cryo-radiator rings, 3-ring radiative cooling crown, and auroral status spire at `y = 14.80 m`.
4. **`tools/models/generate/m3-m6-oasis-basalt-tundra.test.ts`**:
   - 6 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `desert-oasis-qanat-wellhouse` | `ruin` | `12.04 × 13.40 × 12.74 m` | `0.0000` / `-5.59..+7.15` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,376 B` (`31.9%`) |
| `basalt-archipelago-wave-organ` | `station` | `15.54 × 15.60 × 16.29 m` | `0.0000` / `-6.94..+9.35` | `5504 / 5000 / 1000` | `20000 / 5000 / 1000` | `466,712 B` (`44.5%`) |
| `tundra-permafrost-seed-vault` | `station` | `15.78 × 14.80 × 16.71 m` | `0.0000` / `-7.16..+9.55` | `5360 / 5000 / 1000` | `20000 / 5000 / 1000` | `455,480 B` (`43.4%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-oasis-basalt-tundra.test.ts` — **6/6 PASS** (`415 ms`)
- `./node_modules/.bin/biome check` on all 4 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
