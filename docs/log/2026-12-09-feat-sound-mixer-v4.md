# Sound Mixer v4 — Live 18-Generator Soundscape Inspector, Volcanic/Glacial Presets, 1-Click Mix Snapshot & 8-State Progressive Bottom-Yield (`?flags=sound-mixer`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/feat-sound-mixer-v4`
- **Scope:** Strictly inside `apps/web/src/sound-mixer/**` + this log file (zero edits to `apps/web/src/flags/sound-mixer.ts`, `packages/audio/`, `apps/web/src/audio-director/`, `apps/web/src/audio-compass/`, `packages/core`, or `pnpm-lock.yaml`).

## What changed

1. **Live 18-Generator Soundscape Inspector (`model.ts`, `boot.ts`):**
   - Added `resolveSoundMixerGeneratorSoundscape(spec, habitatStatus)` mapping all 18 live built-in world generators (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `volcanic-caldera-v1`, `glacial-icecap-v1`, `alpine-fjord-v1`, `braided-delta-v1`, `coral-atoll-v1`, `archipelago-v1`, `karst-towers-v1`, `canyon-rift-v1`, `cloud-forest-v1`, `salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `terraced-garden-v1`, `fist-of-god-v1`) to their active procedural audio layers (`volcanic-geothermal`, `alpine-glacier`, `cylinder-resonance`, `water-acoustics`, `biome-bed`, `weather`, `fauna`, `beacons`).
   - Added `Wrecked Hulk — Silent` (`spec.condition === 'wrecked'`) alongside `Airless Vacuum — Silent` (`atmosphere.density <= 0.02`) and O'Neill Option B `Glass Window · Muted` zone clarity (normalizing even `6` & odd `3` bands identically to `3L+3W`), rendered live in `[data-sm-soundscape="true"]` / `[data-sm-layers="true"]` with WCAG 2.2 AA (`>= 4.5:1`) contrast and `forced-colors: active` styling.
2. **2 New Curated Acoustic Presets (`5 -> 7` total):**
   - Added **`Volcanic Caldera`** (`volcanic`) and **`Glacial Sanctuary`** (`glacial`) alongside `Explorer Balanced`, `Nature Focus`, `Calm Ambient`, `Cinematic Flight`, and `Silent` with pairwise-distinct gain vectors so `detectSoundMixerPreset()` round-trips unambiguously.
3. **1-Click Copy Mix Preset Snapshot (`model.ts`, `boot.ts`):**
   - Added pure `formatSoundMixerSnapshotText(input)` and controller methods `getGeneratorSoundscape()`, `getMixSnapshotText()`, and `copyMixSnapshot()` (`opts.copyText` -> `navigator.clipboard.writeText` -> `execCommand('copy')` textarea fallback with `finally` DOM cleanup, `aria-live="polite"` announcement, and `clearTimeout(copyResetTimer)` cleanup in `stop()`).
   - Added `button[data-sm-action="copy-snapshot"]` (`Copy Mix Snapshot`) inside `.aw-sm-actions`.
4. **Progressive `#3053`-Aligned 8-State `:where(:has(...))` Bottom-Center Yield (`boot.ts`, `sound-mixer.browser.test.ts`):**
   - Exported `SOUND_MIXER_CSS` with equal-specificity `:where(:has(...))` progressive bottom-center clearance (`14px` calm / empty captions -> `64px` bare captions `:not(:empty)` -> `68px` toast -> `112px` bare captions + toast -> `116px` 1 `.aw-cap-pill` -> `152px` 2 `.aw-cap-pill`s -> `162px` 1 pill + toast -> `198px` 2 pills + toast) and `max-height: calc(100vh - 180px); overflow-y: auto;` on `.aw-sm-panel`.
   - Pinned all 8 states in real Chromium (`sound-mixer.browser.test.ts`) with bounding-box `0 px` overlap verification against live `.aw-p-audio-captions` (`ul.aw-cap-list` + `button.aw-cap-toggle` + `.aw-cap-pill`) and `#3053`-positioned `.aw-toast.aw-show`.

## Checks & measurements

- `./node_modules/.bin/biome check apps/web/src/sound-mixer/` — 4 files checked, 0 issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `./node_modules/.bin/vitest run --root apps/web --project node src/sound-mixer/sound-mixer.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts` — 4 files, 20/20 PASS (`1.08 s`).
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts` — 1/1 PASS (`17 ms`), verifying WCAG 2.2 AA contrast (`>= 4.5:1`) on `.aw-sm-layer-chip`, 7 presets, 1-click snapshot copy + `aria-live="polite"`, and 0-overlap bounding boxes across all 8 progressive `#3053` caption/toast states.
- `./node_modules/.bin/vite build apps/web` — 1,800 modules built cleanly (`1.60 s`).
- `node tools/check/src/cli.ts` — `16/16` repo invariants PASS.
