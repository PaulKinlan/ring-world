# 2026-12-09 — Docs: M3 Living World & M4 Transit/Lore Task Specs Pack

**Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Branch:** `antigravity/docs-m3-m4-living-world-specs`
**Plan reference:** `docs/plan/2026-12-09-future-milestones.md` (merged in PR #1092)

## What was authored

Three pure Layer 4 (`packages/worldgen`) zero-secret, zero-`@arcward/core`-churn task specifications extending the M3–M4 foundation set (alongside PR #1161):

1. **`docs/tasks/worldgen-fauna.md`** (`milestone: M3`, `wave: 16`, `12-living-world.md`):
   - Procedural ring-native fauna lineages, gravity-scaled body plans (`(g / g_0)^(-1/3)`), grounded linear PBR albedos, and zero-allocation `HerdTile` placement driven by `worldgen-tree-of-life` and `worldgen-ecology-grid` behind `?flags=fauna`.
2. **`docs/tasks/worldgen-transit.md`** (`milestone: M4`, `wave: 17`, `13-fast-travel.md`):
   - Deterministic under-floor tube hubs (`foundationHeightAt + FOUNDATION_SHELL_MARGIN_M`), dry surface entrances, twin rim-wall terminals (`>= 12 H`), seam-safe ring-wrapping topology, and `findTransitRoute` behind `?flags=transit` (keeps compressed-ride camera cleanly gated on Paul's `D11` decision).
3. **`docs/tasks/worldgen-lore.md`** (`milestone: M4`, `wave: 17`, `28-lore-and-discovery.md`):
   - Deterministic ring builder culture, condition-consistent failure timeline, 24-concept geometric procedural glyph script (`[0, 1]^2` normalized vector strokes), and progressive-decode site inscriptions behind `?flags=ring-lore` (keeps authored cross-ring mystery cleanly gated on Paul's `LO1` decision).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks`: PASS (all 3 specs parse cleanly in waves 16–17 with valid `depends_on` graph and 0 task-file errors)
- Per `AGENTS.md`, auto-merge is NOT enabled on this new `docs/tasks/*.md` spec PR (held cleanly for `claude planning` / Paul review, noted on `#114`).
