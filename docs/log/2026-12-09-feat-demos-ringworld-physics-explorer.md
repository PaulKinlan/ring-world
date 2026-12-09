# Session Log: Standalone `demos/ringworld-physics-explorer/` (`Refs #736, #1844`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Date:** 2026-12-09
- **Issues:** `Refs #736, #1844`
- **Branch:** `antigravity/feat-demos-ringworld-physics-explorer`

## Summary of Changes

Created standalone interactive Ringworld Scale, Spin-Gravity & Eclipse Explorer under `demos/ringworld-physics-explorer/` (`0` edits to existing files, `packages/core`, `index.ts`, `public.ts`, `pnpm-lock.yaml`, or `.github/workflows`):

1. `demos/ringworld-physics-explorer/physics.ts`: pure Rule-7 physics evaluator (`docs/design/01-physics-and-scale.md`) powered by `@arcward/core`, `@arcward/detmath`, and real `@arcward/light` (`lightAtInto`, `dayLengthS`, `timeForDayFraction`). Computes spin velocity, rotation period, ground rise (`100 km` / `1,000 km`), arch chord/angular width across `phi`, `12*H` rimwall scale height, spinward/anti-spinward `v^2/R` delta-g, Coriolis deflection, `sampleEclipseTimeline`, and deep links into `/?flags=eclipse-watch,arch-lens,photo-mode`.
2. `demos/ringworld-physics-explorer/{index.html,main.ts}`: accessible standalone Vite app (`0` `innerHTML`, `0` `!important`, `:focus-visible`, `prefers-reduced-motion`, `forced-colors`, `aria-live="polite"`, `pagehide`/`pageshow` bfcache lifecycle) with live HiDPI Canvas 2D ring cross-section + shadow-square / orbital star light rays + `@arcward/light` `sunVisible` timeline scrubber, dynamically enriching presets with `@arcward/ringspec` when served by Vite.
3. `demos/ringworld-physics-explorer/explorer.test.ts` (`3/3` PASS via `node --test`, `0` raw `performance.now()`) & `demos/ringworld-physics-explorer/README.md` documenting exact Rule-7 findings.

## Verification

- `node --test demos/ringworld-physics-explorer/explorer.test.ts`: PASS (`3/3` tests, `125ms`).
- `pnpm exec biome check --no-errors-on-unmatched demos/ringworld-physics-explorer/`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`978ms`).
