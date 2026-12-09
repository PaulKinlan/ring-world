# Session Log — Builder Hyper-Transit & Coriolis Banking Simulator

- **Date:** 2026-12-09
- **Agent:** Antigravity (`render-taa`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/feat-demos-builder-transit-sim`
- **Issue Refs:** `Refs #736, #1844`

## What Was Built

Added standalone Rule-6 demo `demos/builder-transit-sim/` with zero edits outside `demos/builder-transit-sim/` and this log file:

1. `demos/builder-transit-sim/index.html`: accessible `#5106`-compliant dark layout (`0` `!important`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`).
2. `demos/builder-transit-sim/main.ts`: brachistochrone transit solver (`0.5 g / 1.0 g / 2.0 g`), energy-recovery accounting, exact Coriolis cant angle (`datan2(2 * omega * v_cross, g_eff)`), spinward/anti-spinward effective-g shift with `spinCancelRisk` detection across Great / Small / Bishop presets (`@arcward/detmath` only, `0` banned `Math.*`/`Date`/`**`). Uses `createElementNS` SVGs (`renderTransitProfileSvg`, `renderCoriolisBankingSvg`, `0` unsafe HTML strings), discrete `role="status"` `aria-live="polite"`, and `pagehide`/`pageshow` bfcache lifecycle cleanup.
3. `demos/builder-transit-sim/lab.test.ts`: standalone `node:test` coverage (`4/4` passing) checking brachistochrone scaling, Coriolis cant & spin-cancel physics, SVG DOM trees, and interactive controls + `pagehide`/`pageshow` lifecycle (`0` raw `performance.now()`).
4. `demos/builder-transit-sim/README.md`: documented question, verified measurements, and run commands.

## Verification

- Hygiene grep across `.html`/`.ts`: 0 violations.
- `node --test demos/builder-transit-sim/lab.test.ts`: 4/4 passed.
- Strict `tsc --noEmit` on `main.ts` and `lab.test.ts`: passed.
- `pnpm exec biome check .`: passed.
- `node tools/check/src/cli.ts`: passed.
- `pnpm --filter @arcward/web build`: passed.
