# 2026-12-10 — 131+ Showcase Wave Batch #2: Marsh Fen Peat Lantern, Caldera Obsidian Seismograph & Orbital Tether Cargo Cradle

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-wetland-volcano-nebula-batch`
- **Scope:** Strictly `tools/models/generate/**` + this session log (zero `assets/`, `packages/`, or `pnpm-lock.yaml` edits). Advances the `131 -> 140` Showcase Wave generator cohort (`6/10` built).

## What was built

Three pure, deterministic, closed 2-manifold CCW procedural 3D biome landmark generators using all 7 `MODEL_BASE_MATERIALS` (`primary`, `secondary`, `accent`, `metal`, `trim`, `stone`, `glass`), grounded at `minY === 0`, symmetric across `x = 0`, and oriented with projecting approach ramps/causeways along `+z` (`maxZ > |minZ|`):

1. **`tools/models/generate/marsh-fen-peat-lantern.ts`** (`ModelKind = 'ruin'`, `buildMarshFenPeatLanternModel`, `wetland-fens-v1` / `mangrove-deltas-v1`):
   - Stilted bog-iron marshland navigation lantern & boardwalk shrine with fieldstone fen-island plinth, `+z` duckboard causeway & will-o'-wisp bollards, bog-iron lantern drum with warm amber core, 3 fog-ring halo tori + vertical reflector ring, twin `+/-x` reed-bell chime masts, and fen-mist weathervane apex at `y = 13.60 m`.
2. **`tools/models/generate/caldera-obsidian-seismograph.ts`** (`ModelKind = 'ruin'`, `buildCalderaObsidianSeismographModel`, `volcanic-arcs-v1` / `obsidian-steppes-v1`):
   - Volcanic tremor-monitoring pendulum tower & basalt shock-ring spire with obsidian-and-basalt isolation plinth, `+z` surveyor ramp & tremor-warning pylons, seismograph pendulum chamber with obsidian-quartz core, 3 damping halo tori + vertical gimbal ring, twin `+/-x` strain-gauge towers, and warning finial at `y = 13.80 m`.
3. **`tools/models/generate/orbital-tether-cargo-cradle.ts`** (`ModelKind = 'station'`, `buildOrbitalTetherCargoCradleModel`, `builders-arch-v1` / `oneill-banded-v1`):
   - Heavy ring-tether cargo transfer terminal, twin electromagnetic hoist towers & landing deck with reinforced octagonal foundation, `+z` freight conveyor ramp & docking pylons, logistics control rotunda with dispatch gallery & dual guardrails, twin `+/-x` electromagnetic hoist towers with vertical induction coil rings, 3-ring tether-capture crown, and docking spire at `y = 16.20 m`.
4. **`tools/models/generate/m3-m6-wetland-volcano-nebula.test.ts`**:
   - 6 Vitest tests verifying watertight closed 2-manifold topology (`0` open edges, `0` non-manifold edges, `0` degenerate triangles, positive signed volume), exact grounding (`minY === 0`), `x = 0` symmetry, `+z` orientation (`maxZ > |minZ|`), all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh` discovery, and byte-exact deterministic `encodeModelGlb -> decodeModelGlb` roundtrip within `MODEL_LIMITS`.

## Measured Budgets & Verification

| Model | Kind | Dimensions (`W × H × D`) | `minY` / `z` Range | LOD Tris (`0/1/2`) | Cap (`0/1/2`) | Encoded GLB |
| --- | --- | --- | --- | --- | --- | --- |
| `marsh-fen-peat-lantern` | `ruin` | `12.18 × 13.60 × 12.81 m` | `0.0000` / `-5.61..+7.20` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,376 B` (`31.9%`) |
| `caldera-obsidian-seismograph` | `ruin` | `12.24 × 13.80 × 12.89 m` | `0.0000` / `-5.64..+7.25` | `3992 / 3000 / 600` | `12000 / 3000 / 600` | `334,360 B` (`31.9%`) |
| `orbital-tether-cargo-cradle` | `station` | `15.80 × 16.20 × 16.74 m` | `0.0000` / `-7.09..+9.65` | `5424 / 5000 / 1000` | `20000 / 5000 / 1000` | `460,472 B` (`43.9%`) |

### Checks Run
- `pnpm --filter ./tools/models exec vitest run generate/m3-m6-wetland-volcano-nebula.test.ts` — **6/6 PASS** (`366 ms`)
- `./node_modules/.bin/biome check` on all 4 TypeScript files — **0 issues**
- `./node_modules/.bin/tsc -p tools/models/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
