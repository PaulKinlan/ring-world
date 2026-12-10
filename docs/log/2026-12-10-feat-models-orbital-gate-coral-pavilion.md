# 2026-12-10 — 101+ Showcase Wave Batch #1: `orbital-ring-arch-gate` & `coral-atoll-tide-pavilion`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-orbital-gate-coral-pavilion`
- **Scope:** Strictly `tools/models/generate/{orbital-ring-arch-gate.ts,coral-atoll-tide-pavilion.ts,m3-m6-orbital-gate-coral-pavilion.test.ts}` and this log file. Zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`.

## Generators Added (`ModelKind = 'station'`)

1. **`tools/models/generate/orbital-ring-arch-gate.ts`** (`buildOrbitalRingArchGateModel`, `~16.4 m × 15.6 m × 12.2 m`):
   - Monumental Builder orbital launch/transit gateway arch with grounded volcanic-stone abutment plinths (`y = 0.000 m`), recessed magnetic launch channel, projecting `+z` approach ramp & threshold beacon bollards (`maxZ > |minZ|`).
   - Twin-rib parabolic Builder gateway arch suspending a vertical XY-plane orbital transit ring torus (`metal`) + inner harmonic conduit ring (`glass`) anchored by 8 radial tension struts and topped by a cantilevered traffic-control bridge.
   - Twin bilaterally symmetric flanking beacon pylons (`+/-x`) with panoramic telemetry lanterns, dual circular beacon halo tori, and glowing spire tips reaching `y = 15.60 m`.
   - Measured deterministic GLB output: `15,696` verts, `lodTris=[5232, 5000, 1000]`, `445,484 B`, `sha256=7deee80d86ab`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/coral-atoll-tide-pavilion.ts`** (`buildCoralAtollTidePavilionModel`, `~14.6 m × 10.8 m × 15.2 m`):
   - Sunlit coastal lagoon observatory & causeway shelter with grounded coral-limestone reef footings (`y = 0.000 m`), 6 radial marine stilt piers, recessed tide-pool undercroft, and a projecting `+z` stepped causeway & boarding jetty flanked by twin solar channel lanterns (`maxZ > |minZ|`).
   - Circular elevated boardwalk deck with dual alloy guardrail tori, 8 perimeter shade columns, panoramic `glass` lagoon observatory drum, overhanging vaulted sunlit parasol cupola with dual sea-breeze halo tori, clerestory skylight, and tide-gauge mast reaching `y = 10.80 m`.
   - Twin symmetric lagoon outrigger viewing pods (`+/-x`) with grounded coral footings, miniature `glass` tide-pool domes, halo rings, and glowing mooring lanterns.
   - Measured deterministic GLB output: `17,136` verts, `lodTris=[5712, 5000, 1000]`, `482,936 B`, `sha256=0d92b5ce182e`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

## Verification

- `biome check` on all 3 files: **0 issues**.
- `tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- `vitest run generate/m3-m6-orbital-gate-coral-pavilion.test.ts`: **1/1 file, 4/4 PASS**.
