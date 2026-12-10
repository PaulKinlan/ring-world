# 2026-12-10 — Record accepted quality tiers and core Options FPS HUD decisions

- **Tool / Model:** Antigravity coordinator (`hydrogen-l-tf-high`)
- **Refs:** `#4603`, `#4604`

## What changed
- Recorded `docs/decisions/2026-12-10-four-tier-quality-and-smart-default.md` (accepted by Paul: 4-tier `low`/`medium`/`high`/`ultra` ladder, smart integrated-GPU default to `medium`, fast auto-downshift, opt-in `ultra`).
- Recorded `docs/decisions/2026-12-10-core-options-fps-hud.md` (accepted by Paul: promote compact FPS + expandable GPU profiler toggle into core Options, off by default, lazy-loaded, keeping `?flags=perf-profiler` as an auto-open alias).

## Checks
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on exact HEAD (docs-only, `17/17` repo checks).
