# Audio Compass v3 — 18-Generator Soundscape Profiles, Wrecked-Hulk Silence, 1-Click Acoustic Snapshot & Zero-Overlap CSS Guards (`?flags=audio-compass`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-audio-compass-v3`
- **Scope:** Strictly inside `apps/web/src/audio-compass/**` + this log file (zero edits to `apps/web/src/flags/audio-compass.ts`, `packages/core`, `packages/audio/`, `apps/web/src/audio-director/`, `apps/web/src/sound-mixer/`, or `pnpm-lock.yaml`).

## What changed

1. **All 18 built-in world generators mapped to procedural soundscape profiles (`apps/web/src/audio-compass/radar.ts`):**
   - Added `resolveAudioCompassSoundscapeClass(spec)` mapping all 18 pluggable world generators (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `volcanic-caldera-v1`, `glacial-icecap-v1`, `alpine-fjord-v1`, `braided-delta-v1`, `coral-atoll-v1`, `archipelago-v1`, `karst-towers-v1`, `canyon-rift-v1`, `cloud-forest-v1`, `salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `terraced-garden-v1`, `fist-of-god-v1`) with safe topology fallbacks.
   - Extended `buildSpatialCueRadar` with generator-aware nature cues: `Geothermal Steam Vents & Sub-Tremor` (`volcanic-caldera-v1`), `Glacial Ice-Shelf & Spindrift` (`glacial-icecap-v1` / `alpine-fjord-v1`), `River Rapids & Cascades` (`braided-delta-v1` / `karst-towers-v1` / `cloud-forest-v1`), `Arid Basin Wind` (`desert-dunes-v1` / `mesa-buttes-v1` / `salt-flats-v1`), and `Glass Window Shimmer (Surface Muted)` on O'Neill Option B glass window strips.
2. **Wrecked-Hulk silence & Option B window zone clarity (`radar.ts` + `boot.ts`):**
   - Extended `AudioCompassHabitatStatus` additively with `isWrecked`, `isSilent` (`isAirless || isWrecked`), `zoneStatusLabel` (`Glass Window · Muted` on Option B window strips), and `soundscapeClass`.
   - `spec.condition === 'wrecked'` now displays `Wrecked Hulk — Silent`, suppresses atmospheric `nature` / `weather` cues, and preserves navigation landmarks as visual bearings.
   - Added high-contrast `[data-ac-soundscape="true"]` badge (`>= 4.5:1` WCAG 2.2 AA contrast) inside `.aw-ac-habitat`.
3. **1-Click Copy Acoustic Snapshot (`radar.ts` + `boot.ts`):**
   - Added pure `formatAcousticSnapshotText(input)` and controller methods `getAcousticSnapshotText()` / `copyAcousticSnapshot()` with `opts.copyText` seam -> `navigator.clipboard.writeText` -> `execCommand('copy')` textarea fallback (with `finally` DOM cleanup), `aria-live="polite"` confirmation, and clean `clearTimeout` teardown in `stop()`.
   - Added `button[data-ac-action="copy-snapshot"]` (`Copy Acoustic Snapshot`) inside `.aw-ac-actions`.
4. **Zero-overlap responsive HUD CSS guards (`boot.ts`):**
   - Added `@media (max-width: 980px)` top-center yield (`body:has(.aw-oneill-pill:not([hidden])) .aw-ac-host, body:has(.aw-first-light:not([hidden])) .aw-ac-host { top: 108px; }`) and `max-height: calc(100vh - 180px); overflow-y: auto;` on `.aw-ac-drawer` so the drawer never collides with `.aw-oneill-pill`, `.aw-first-light`, `Share | Saved`, `.aw-p-audio-captions`, or `.aw-toast.aw-show`.

## Checks & measurements

- `./node_modules/.bin/biome check apps/web/src/audio-compass/` — 5 files checked, 0 errors.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-compass/audio-compass.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts` — 4 files, 17/17 tests PASS.
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/audio-compass/audio-compass.browser.test.ts` — 1/1 PASS (189 ms), verifying WCAG 2.2 AA contrast (`>= 4.5:1`), 1-click snapshot copy + `aria-live="polite"`, narrow-viewport `.aw-oneill-pill` yield (`108px` <-> `12px`), and `0 px` bounding-box overlap against `Share | Saved`, `.aw-oneill-pill`, `.aw-p-audio-captions`, and `.aw-toast.aw-show`.
- `./node_modules/.bin/vite build apps/web` — production bundle built cleanly (`2.25s`).
- `node tools/check/src/cli.ts` — `16/16` repo invariants PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
