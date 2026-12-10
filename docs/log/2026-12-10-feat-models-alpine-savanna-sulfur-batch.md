# 2026-12-10 — 101+ Showcase Wave Batch #4: `alpine-fjord-cable-terminal`, `savanna-baobab-water-tower` & `sulfur-caldera-thermal-vent`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-alpine-savanna-sulfur-batch`
- **Scope:** Strictly `tools/models/generate/{alpine-fjord-cable-terminal.ts,savanna-baobab-water-tower.ts,sulfur-caldera-thermal-vent.ts,m3-m6-alpine-savanna-sulfur.test.ts}` and this log file. Zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`.

## Generators Added (3-Model Biome Landmark Batch)

1. **`tools/models/generate/alpine-fjord-cable-terminal.ts`** (`ModelKind = 'station'`, `buildAlpineFjordCableTerminalModel`, `~15.2 m × 14.8 m × 15.6 m`, matching `alpine-peaks-v1` / `fjord-coast-v1`):
   - Grounded granite summit plinth (`y = 0.000 m`), cantilevered `+z` tramway arrival deck & docking ramp with twin glowing beacons (`maxZ > |minZ|`).
   - Elevated circular concourse with dual alloy guardrail tori, panoramic `glass` alpine waiting lounge, vaulted avalanche-shed cupola with snow-melt halo tori, weather-beacon spire (`y = 14.80 m`), and twin bilaterally symmetric cable-sheave gantry towers (`+/-x`) topped by vertical XY-plane bullwheel sheave tori.
   - Measured deterministic GLB output: `16,548` verts, `lodTris=[5516, 5000, 1000]`, `467,648 B`, `sha256=d6aa2f1ec1a5`.

2. **`tools/models/generate/savanna-baobab-water-tower.ts`** (`ModelKind = 'station'`, `buildSavannaBaobabWaterTowerModel`, `~14.6 m × 13.8 m × 15.0 m`, matching `savanna-plains-v1`):
   - Grounded terraced ochre-stone catchment cistern basin (`y = 0.000 m`) with 8 splayed baobab-ribbed adobe buttress piers, projecting `+z` caravan watering ramp & twin solar trail lanterns (`maxZ > |minZ|`).
   - Circular shaded veranda with dual alloy guardrail tori, bulbous elevated adobe cistern tank with tension hoop, `glass` evaporation-condenser clerestory, overhanging acacia-shade parasol dome with dual wind-catcher halo tori, water-level beacon apex (`y = 13.80 m`), and twin symmetric watering-trough outrigger pavilions (`+/-x`).
   - Measured deterministic GLB output: `15,756` verts, `lodTris=[5252, 5000, 1000]`, `447,056 B`, `sha256=ae4b74772de2`.

3. **`tools/models/generate/sulfur-caldera-thermal-vent.ts`** (`ModelKind = 'ruin'`, `buildSulfurCalderaThermalVentModel`, `~11.8 m × 13.4 m × 12.2 m`, matching `volcanic-arcs-v1`):
   - Grounded three-tier hexagonal basalt caldera foundation (`y = 0.000 m`), projecting `+z` obsidian service causeway & twin sulfur-hazard pylons (`maxZ > |minZ|`).
   - Stepped hexagonal geothermal condenser stack with pressurized `glass` mineral-vapor chambers, 4 concentric alloy heat-exchanger radiator halo tori, 4 bilaterally symmetric pressure-relief chimney stacks (`primary` + `accent` vent cones), and glowing geothermal condenser beacon (`y = 13.40 m`).
   - Measured deterministic GLB output: `9,528` verts, `lodTris=[3176, 3000, 600]`, `270,720 B`, `sha256=806d7f81e636`.

## Verification

- `biome check` on all 4 generated files: **0 issues**.
- `tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- `tools/models` Vitest (`generate/m3-m6-alpine-savanna-sulfur.test.ts`): **1/1 file, 6/6 PASS** (`0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`, deterministic GLB roundtrip within `MODEL_LIMITS`).
