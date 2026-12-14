# Log: Audio Compass v7 — Live 4-Panel `.aw-top-right` Clearance & Mobile Clamp

- **Date:** 2026-12-10
- **Author:** antigravity previous model (`testkit-fix`)
- **Branch:** `antigravity/feat-audio-compass-v7-top-right-clearance`
- **Scope (`owns`):** `apps/web/src/audio-compass/{boot.ts,radar.ts,audio-compass.test.ts,audio-compass.browser.test.ts}`

## What Changed
1. **Monotonic live 4-panel `.aw-top-right` clearance (`apps/web/src/audio-compass/boot.ts`):**
   - Replaced the static `top: 104px` placement (which collided with `.aw-p-options` at `y ≈ 104..142 px` and `.aw-p-tool-dock` at `y ≈ 150..190 px` on live bare `/`) with a monotonic equal-specificity `(0,1,0)` `:where(body:has(...))` stack:
     - Base `.aw-ac-host`: `top: 60px; right: 12px;` (clears `.aw-p-share`)
     - `.aw-p-help:not([hidden])`: `top: 108px;`
     - `@media (max-width: 980px)` `.aw-oneill-pill` / `.aw-first-light`: `top: 108px;` (single) / `top: 152px;` (both)
     - `.aw-p-options:not([hidden])`: `top: 156px;`
     - `.aw-p-tool-dock:not([hidden])`: `top: 204px;`
   - Because every rule shares `(0,1,0)` specificity in strictly ascending `top` order (`60 -> 108 -> 152 -> 156 -> 204px`), the CSS cascade computes `max(...)` automatically on desktop (`1440×900`), tablet (`820×820`), and mobile (`390×844`) — preventing narrow-viewport center pills from pulling `.aw-ac-host` back up onto `.aw-p-options`/`.aw-p-tool-dock`.
   - Placed `@media (max-width: 600px)` full-width layout (`left: 12px; right: 12px;`, `.aw-ac-drawer { width: 100%; }`) after `.aw-ac-drawer` and all `:where(...)` top rules (preserving the monotonic `top` yields so mobile also clears all 4 live `.aw-top-right` panels), and placed bottom-bar caption/toast `max-height` yields (`max(180px, calc(100vh - 380px))` / `max(180px, calc(100vh - 448px))`) after mobile so drawers never overlap `.aw-toast.aw-show` or `.aw-p-audio-captions` at `top: 204px`. Zero `!important`.
2. **Case-insensitive & trimmed generator normalization (`apps/web/src/audio-compass/radar.ts`):**
   - Normalized trimmed/lowercase generator IDs in `hasCuratedAudioCompassGenerator`, `resolveAudioCompassOptionBBandPairs`, and `resolveAudioCompassSoundscapeClass` while preserving `Object.hasOwn` prototype safety.
3. **Tests (`audio-compass.test.ts`, `audio-compass.browser.test.ts`):**
   - Pinned the monotonic `.aw-top-right` `:where(...)` selectors, post-base `@media (max-width: 600px)` ordering, bottom-bar `max-height` ordering, and case-insensitive/trimmed Option B & generator lookups in Node unit tests.
   - Upgraded the real Chromium test to mount all four live `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`) plus `.aw-p-compass`, `.aw-oneill-pill`, `.aw-first-light`, `.aw-p-audio-captions`, and `.aw-toast.aw-show`, proving `0 px` overlap across `1440×900` (`204 -> 156 -> 108 -> 60px`), `820×820` (`204 -> 152 -> 108 -> 60px`), and `390×844` mobile (`top: 204px` full-width `width > 340px`, `0 px` overflow, and `60px`/`108px` collapse when secondary panels hide).

## Verification
- `./node_modules/.bin/biome check apps/web/src/audio-compass/`: **5 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-compass.test.ts` + `bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/audio-compass/audio-compass.browser.test.ts`): **1/1 PASS**
- `pnpm --filter @arcward/web build`: **PASS**
