# 2026-12-10 — 111+ Showcase Wave Batch #2: `biolum-fjord-tidal-observatory`, `redwood-caldera-canopy-cathedral` & `volcanic-fumarole-geothermal-forge`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-fjord-cathedral-forge-batch`
- **Scope:** Strictly `tools/models/generate/{biolum-fjord-tidal-observatory.ts,redwood-caldera-canopy-cathedral.ts,volcanic-fumarole-geothermal-forge.ts,m3-m6-fjord-cathedral-forge.test.ts}` and this log file. Zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`.

## Generators Added (3-Model Biome Landmark Batch)

1. **`tools/models/generate/biolum-fjord-tidal-observatory.ts`** (`ModelKind = 'station'`, `buildBiolumFjordTidalObservatoryModel`, `~14.6 m × 14.2 m × 15.4 m`, matching `bioluminescent-fjords-v1`):
   - Grounded fjord-granite sea-wall plinth (`y = 0.000 m`), tidal moon-pool undercroft, projecting `+z` boarding jetty & twin bioluminescent tide-marker pylons (`maxZ > |minZ|`).
   - Elevated circular tide-deck with dual alloy guardrail tori, panoramic `glass` marine-bioluminescence observatory drum, vaulted sea-glass cupola dome with halo tori, glowing fjord beacon spire (`y = 14.20 m`), and twin bilaterally symmetric fjord hydrophone outrigger towers (`+/-x`).
   - Measured deterministic GLB output: `15,132` verts, `lodTris=[5044, 5000, 1000]`, `430,832 B`, `sha256=dd255e912ea7`.

2. **`tools/models/generate/redwood-caldera-canopy-cathedral.ts`** (`ModelKind = 'station'`, `buildRedwoodCalderaCanopyCathedralModel`, `~15.0 m × 16.0 m × 15.6 m`, matching `redwood-calderas-v1`):
   - Grounded volcanic-basalt terrace plinth (`y = 0.000 m`) with 8 soaring arched redwood flying buttresses, projecting `+z` cathedral approach stair ramp & twin hearth-lantern columns (`maxZ > |minZ|`).
   - Elevated circular nave gallery with dual alloy guardrail tori, soaring `glass` stained-canopy nave drum, vaulted redwood-and-alloy cathedral cupola ringed by triple halo tori (`metal`), glowing canopy bell-spire (`y = 16.00 m`), and twin symmetric redwood belfry outrigger towers (`+/-x`).
   - Measured deterministic GLB output: `15,780` verts, `lodTris=[5260, 5000, 1000]`, `447,636 B`, `sha256=1e3572f82e42`.

3. **`tools/models/generate/volcanic-fumarole-geothermal-forge.ts`** (`ModelKind = 'ruin'`, `buildVolcanicFumaroleGeothermalForgeModel`, `~12.2 m × 14.0 m × 12.6 m`, matching `volcanic-arcs-v1`):
   - Grounded three-tier octagonal obsidian-and-basalt forge plinth (`y = 0.000 m`), projecting `+z` ingot-cart approach ramp & twin ember bollards (`maxZ > |minZ|`).
   - Armored octagonal furnace crucible hall with pressurized `glass` magma-view windows, stepped alloy chimney flue encircled by 4 concentric heat-sink radiator halo tori (`metal`), 4 bilaterally symmetric angled tuyere exhaust stacks (`primary` + `accent` flame vents), and glowing chimney apex (`y = 14.00 m`).
   - Measured deterministic GLB output: `9,744` verts, `lodTris=[3248, 3000, 600]`, `276,320 B`, `sha256=8afc57972dc7`.

## Verification

- `biome check` on all 4 generated files: **0 issues**.
- `tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- `tools/models` Vitest (`generate/m3-m6-fjord-cathedral-forge.test.ts`): **1/1 file, 6/6 PASS** (`0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`, deterministic GLB roundtrip within `MODEL_LIMITS`).
