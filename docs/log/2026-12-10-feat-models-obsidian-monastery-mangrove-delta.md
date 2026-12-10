# 2026-12-10 — 101+ Showcase Wave Batch #2: `obsidian-steppe-monastery` & `mangrove-delta-stilt-sanctuary`

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-obsidian-monastery-mangrove-delta`
- **Scope:** Strictly `tools/models/generate/{obsidian-steppe-monastery.ts,mangrove-delta-stilt-sanctuary.ts,m3-m6-obsidian-monastery-mangrove-delta.test.ts}` and this log file. Zero edits to `assets/`, `packages/`, prior logs, or `pnpm-lock.yaml`.

## Generators Added

1. **`tools/models/generate/obsidian-steppe-monastery.ts`** (`ModelKind = 'ruin'`, `buildObsidianSteppeMonasteryModel`, `~11.8 m × 14.2 m × 12.6 m`, matching `obsidian-steppes-v1`):
   - Three-tier stepped octagonal volcanic-obsidian plinth grounded flush on `y = 0.000 m` with a projecting `+z` ceremonial approach ramp and twin glowing brazier pillars (`maxZ > |minZ|`).
   - Cloistered wind-carved sanctuary drum with 8 obsidian buttress monolith ribs framing a faceted dark-`glass` meditation clerestory and sanctuary alloy collar ring.
   - Soaring crystalline `glass` resonator obelisk encircled by triple concentric alloy harmonic halo tori, flanked by 4 symmetric tuning prongs (`primary` + `accent` emitters) and crowned by a glowing apex resonator at exact `y = 14.20 m`.
   - Measured deterministic GLB output: `11,328` verts, `lodTris=[3776, 3000, 600]`, `317,524 B`, `sha256=f8683aaf4114`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/mangrove-delta-stilt-sanctuary.ts`** (`ModelKind = 'station'`, `buildMangroveDeltaStiltSanctuaryModel`, `~14.2 m × 13.6 m × 15.0 m`, matching `mangrove-deltas-v1`):
   - Wide-splayed arched mangrove-root buttress stilts grounded on estuarine silt-anchor stone pilings (`y = 0.000 m`), central tidal-gauge sluice column, and projecting `+z` arched boardwalk ramp & canoe mooring landing with twin reed-lantern buoys (`maxZ > |minZ|`).
   - Circular elevated woven boardwalk deck encircled by dual alloy handrail tori, 6 graceful arched canopy ribs, panoramic `glass` observation drum, upper watchtower with vaulted leaf-ribbed dome, dual mist-collector halo tori, glowing canopy beacon reaching exact `y = 13.60 m`, and twin bilaterally symmetric stilted tidal-nest outrigger platforms (`+/-x`).
   - Measured deterministic GLB output: `16,080` verts, `lodTris=[5360, 5000, 1000]`, `455,480 B`, `sha256=4512ed13579c`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

## Verification

- `biome check` on all 3 generated files: **0 issues**.
- `tsc -p tools/models/tsconfig.json --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- `tools/models` Vitest (`generate/m3-m6-obsidian-monastery-mangrove-delta.test.ts`): **1/1 file, 4/4 PASS**.
