# 2026-12-09 — Audio Compass v2: Habitat-Aware Spatial Cue Radar, O'Neill Option B Acoustic Indicator & Category Filter (`apps/web/src/audio-compass/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-audio-compass-v2`
**Scope:** `apps/web/src/audio-compass/{radar,boot,audio-compass.test,audio-compass.browser.test}.ts`, `docs/log/2026-12-09-feat-audio-compass-v2.md`

## What Was Built

Upgraded `?flags=audio-compass` (`apps/web/src/audio-compass/**`) with a habitat-aware Spatial Cue Radar, O'Neill Option B Acoustic Indicator, and Accessible Cue Category Filter inside the existing `Alt+Shift+8` drawer (zero new HUD pills, preserving exact `.aw-ac-host` `top: 12px; right: 184px;` anchor & `Alt+Shift+8` / capture `Escape` behavior byte-for-byte, cold-boot-diet safe):

- **`apps/web/src/audio-compass/radar.ts`**:
  - Pure `resolveAudioCompassHabitatStatus(spec, pos)`: detects `Atmospheric` vs `Airless Vacuum — Silent` (`density <= 0.02`) and O'Neill Option B `Land Strip k/N` vs `Glass Window Strip k/N` (normalizing both even `6` and odd `3` Option B `bands` via `stripCount = n % 2 === 0 ? n : n * 2` and wrap-safe `absS(pos)`).
  - Pure `parseAudioCompassWeatherDetail(detail)`, `buildSpatialCueRadar(input)`, `filterSpatialCueRadar(cues, category)`, `formatRadarDistance(distanceM)`, and `formatSpatialRadarSummary(cues, category, habitat)` across `All | Navigation | Nature | Weather`, automatically suppressing atmospheric `nature`/`weather` cues in airless vacuum while preserving visual navigation bearing cues.
- **`apps/web/src/audio-compass/boot.ts`**:
  - Renders the Habitat & Option B Acoustic Status Strip (`[data-ac-habitat]`), accessible `role="group"` `aria-pressed` Category Filter Bar (`All | Navigation | Nature | Weather`), and Spatial Cue Radar list (`ul[data-ac-radar]`) inside the existing drawer using 100% DOM APIs (zero `innerHTML`).
  - Announces filter & directional summaries via `aria-live="polite"`; listens passively to `arcward:weather` / `arcward:weather-coupled` (cleaned up on `onRingChange` and idempotent `stop()`); WCAG 2.2 AA (`>= 4.5:1`), `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`, `#5106`-clean CSS.
  - Additive `habitat`, `categoryFilter`, `visibleCueCount` on `AudioCompassStatus` and `getCategoryFilter()`, `setCategoryFilter()`, `getVisibleCues()` on `AudioCompassController`.
- **`apps/web/src/audio-compass/{audio-compass.test,audio-compass.browser.test}.ts`**:
  - Pinned even (`6`) & odd (`3`) Option B strip resolution, airless vacuum cue suppression, storm front weather cue integration, category filtering, `aria-live="polite"` announcements, exact `.aw-ac-host` `top: 12px; right: 184px;` anchor, and full teardown.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-compass/`: PASS (`5` files, `0` issues).
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (`0` errors).
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-compass/audio-compass.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: PASS.
- Real Chromium `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/audio-compass/audio-compass.browser.test.ts`: PASS.
- `./node_modules/.bin/vite build apps/web`: PASS.
- `node tools/check/src/cli.ts`: PASS (`16/16`).
