# Session Log — Caves, Scrith Bedrock & Builder Archeology Lab

- **Date:** 2026-12-09
- **Agent:** Antigravity (`render-taa`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-demos-cave-and-archeology-lab`
- **Issue Refs:** `Refs #736, #1844`

## What Was Built

Added standalone Rule-6 demo `demos/cave-and-archeology-lab/` with zero edits outside `demos/cave-and-archeology-lab/` and this log file:

1. `demos/cave-and-archeology-lab/index.html`: accessible `#5106`-compliant dark layout (`0` `!important`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`).
2. `demos/cave-and-archeology-lab/main.ts`: cross-section strata model (topsoil, geological overburden, limestone/basalt vault, subterranean water table, `30 m` Scrith floor plate, Starwell skylight shaft illuminated via `@arcward/light`, Echo-Stone pillars) paired with Sabine RT60 cavity reverb, Rayleigh 3D room modes, and Echo-Stone Builder glyph harmonic intervals (`@arcward/detmath` only, `0` banned `Math.*`/`Date`/`**`). Uses `createElementNS` SVG (`0` unsafe HTML strings), discrete `role="status"` `aria-live="polite"`, and `pagehide`/`pageshow` bfcache listener lifecycle cleanup.
3. `demos/cave-and-archeology-lab/lab.test.ts`: standalone `node:test` suite (`4/4` passing) covering Scrith & Starwell presets, Sabine RT60 / eigenmode scaling, glyph 3:2 ratio verification, SVG namespace trees, and DOM/bfcache interaction (`0` raw `performance.now()`).
4. `demos/cave-and-archeology-lab/README.md`: documented question, verified measurements, and standalone run commands.

## Verification

- Hygiene grep across `.html`/`.ts`: 0 violations.
- `node --test demos/cave-and-archeology-lab/lab.test.ts`: 4/4 passed.
- Strict `tsc --noEmit` on `main.ts` and `lab.test.ts`: passed.
- `pnpm exec biome check .`: passed.
- `node tools/check/src/cli.ts`: passed.
- `pnpm --filter @arcward/web build`: passed.
