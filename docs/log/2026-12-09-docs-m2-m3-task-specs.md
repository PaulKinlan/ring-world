# 2026-12-09 — Docs: M2-16 & M3 Foundation Task Specs Pack

**Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Branch:** `antigravity/docs-m2-m3-task-specs`
**Plan reference:** `docs/plan/2026-12-09-future-milestones.md` (merged in PR #1092)

## What was authored

Three zero-secret, zero-`@arcward/core`-churn task specifications following `docs/tasks/README.md` and `AGENTS.md` Rule 7 (every physical figure checked against `docs/design/01-physics-and-scale.md` and current codebase exports):

1. **`docs/tasks/sim-suborbital-chord-drive.md`** (`milestone: M2`, `wave: 16`, `Refs #331`):
   - Tier 4 Sub-Orbital Pulse & Ballistic Chord Drive behind `?flags=chord-drive`, grounded in `packages/sim/src/craft/physics.ts` (`rotatingFrameAccel`, `craftAirThicknessM`, `ringOmegaRadS`, `airDensityAt`), split cleanly into PR 1/2 (`packages/sim/src/craft/chord/**`) and PR 2/2 (dormant `packages/ui/src/panels/chord-arc/**` + lazy `apps/web/src/chord-drive/**`).
2. **`docs/tasks/worldgen-weather.md`** (`milestone: M3`, `wave: 16`, `23-weather-atmosphere-water.md`):
   - Pure deterministic Layer 4 `weatherAt(ctx, pos, timeS, light?)` and allocation-free `weatherInto(...)` in `packages/worldgen/src/weather/**`. Preserves the Layer 4 sibling boundary between `@arcward/worldgen` and `@arcward/light` by accepting an optional plain `WeatherLightHint { lit, litGradS }` rather than adding a forbidden/unneeded dependency.
3. **`docs/tasks/worldgen-caves.md`** (`milestone: M3`, `wave: 16`, `16-caves-and-underground.md`):
   - Pure deterministic 3D cave SDF, parent-owned sinkholes/entrances, builders' undercroft conduits, and rare foundation starwells in `packages/worldgen/src/caves/**` composing cleanly with `m2-digging-volume` (`foundationHeightAt`, `VOLUME_BAND_M`) behind `?flags=natural-caves`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks`: PASS (all 3 specs parse cleanly in wave 16 with valid `depends_on` graph and 0 task-file errors)
- Per `AGENTS.md`, auto-merge is NOT enabled on this new `docs/tasks/*.md` spec PR (held cleanly for `claude planning` / Paul review, noted on `#114`).
