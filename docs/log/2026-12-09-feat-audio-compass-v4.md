# Audio Compass v4 — 20/20 Generator Parity, Habitat Cue Filter Chips & 1440×900 / 820×820 Zero-Overlap Verification (`?flags=audio-compass`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-audio-compass-v4`
- **Scope:** Strictly inside `apps/web/src/audio-compass/{radar,boot,audio-compass.test,audio-compass.browser.test}.ts` + this log file (zero edits to `apps/web/src/flags/audio-compass.ts`, `packages/audio/`, `audio-director/`, `sound-mixer/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills).

## What changed

1. **Full 20/20 Built-In Generator Parity (`radar.ts`):**
   - Added dedicated soundscape profiles & directional nature radar cues for `#3086`'s newly landed generators:
     - `badlands-hoodoos-v1` -> `Painted Badlands · Aeolian Hoodoo Flutes` (`Aeolian Hoodoo Flutes & Arroyos`)
     - `glacial-lagoons-v1` -> `Proglacial Lagoon · Calving Ice & Brash Slush` (`Proglacial Calving Ice & Brash Slush`)
   - Exported `listAudioCompassGeneratorIds()` and verified 1:1 parity against live `listWorldGenerators()` (`20/20` built-in generators) in `audio-compass.test.ts`.
2. **Interactive Cue Category Filter Chips (`All | Navigation | Nature | Weather | Habitat`) + Live Count (`radar.ts`, `boot.ts`):**
   - Extended `AUDIO_COMPASS_CUE_CATEGORIES` additively with `'habitat'`, emitting a live habitat acoustics cue (`O'Neill Glass Window · Coriolis Hull Bed`, `O'Neill Land Strip · Interior FDN Hall`, `O'Neill Enclosed Cylinder · Interior FDN Hall`, or `Open Ring · <soundscapeClass>`) on pressurized habitats while keeping airless vacuum & wrecked hulks strictly silent (`0` atmospheric/habitat cues).
   - Added live filtered count indicator `[data-ac-filter-count="true"]` alongside `aria-pressed` filter buttons and `aria-live="polite"` summaries.
3. **1440×900 Desktop + 820×820 Stacked Narrow Yield Zero-Overlap Guards (`boot.ts`, `audio-compass.browser.test.ts`):**
   - Upgraded `@media (max-width: 980px)` yield rules to equal-specificity `body:where(:has(...))` rules handling single (`top: 108px`) and stacked double (`.aw-oneill-pill` + `.aw-first-light` -> `top: 152px`, matching `#3088`), plus progressive `#3053`-aligned `.aw-ac-drawer` `max-height` clearance for active `.aw-p-audio-captions:not([hidden]):not(:empty)` & `.aw-toast.aw-show`.
   - Pinned `await page.viewport(1440, 900)` and `await page.viewport(820, 820)` real Chromium bounding-box `0 px` overlap checks against `Share | Saved`, `.aw-oneill-pill`, `.aw-first-light`, `.aw-p-audio-captions` (`ul.aw-cap-list` + `button.aw-cap-toggle` + 2 `.aw-cap-pill`s), and `.aw-toast.aw-show`.

## Checks

- `./node_modules/.bin/biome check apps/web/src/audio-compass/` — 5 files checked, 0 issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-compass/audio-compass.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts` — 4 files, 17/17 PASS (`3.14 s`, `20/20` generator parity verified against `listWorldGenerators()`).
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/audio-compass/audio-compass.browser.test.ts` — 1/1 PASS (`221 ms`, `1440×900` + `820×820` zero-overlap verified).
- `./node_modules/.bin/vite build apps/web` — 1,832 modules built cleanly (`1.71 s`).
- `node tools/check/src/cli.ts` — `16/16` repo invariants PASS.
