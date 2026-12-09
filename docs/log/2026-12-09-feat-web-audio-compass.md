# 2026-12-09 — Spatial Audio Compass & Airborne Variometer Cue (`?flags=audio-compass`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-compass`

## What was built

Added a strictly opt-in, cold-boot-diet-safe spatial audio orientation & accessibility (`docs/design/30-accessibility.md`) flag behind `?flags=audio-compass` (`6` new files strictly inside `apps/web/src/audio-compass/**`, `apps/web/src/flags/audio-compass.ts`, and this log; zero edits to `packages/audio/`, `audio-director/`, `flag-hub/`, `offline-cache/`, `perf-profiler/`, `packages/core`, or `pnpm-lock.yaml`):

1. **`apps/web/src/audio-compass/synth.ts` — Spatial Ear-Cons, Landmark Ping & Airborne Variometer:**
   - Zero-sample Web Audio harmonic chimes (`OscillatorNode` + `GainNode` + `StereoPannerNode`, cleanly folded to `pan = 0` under `a11y-settings.mono`, never closing a shared `AudioContext` on `stop()`).
   - Cardinal crossing detector (`detectCardinalCrossing`) emitting distinct subtle Ringworld cardinal ticks (`Spinward 587.33 Hz`, `Port Rim 440 Hz`, `Anti-Spinward 392 Hz`, `Starboard Rim 493.88 Hz`) as the player turns.
   - Deterministic ring-seeded nearest-landmark resolver (`findNearestRingLandmark`) + on-demand stereo-panned two-partial harmonic bell (`playLandmarkPing`) encoding azimuth in stereo pan and distance (`10..5,000 m`) logarithmically in pitch (`880..293.66 Hz`).
   - Optional WCAG-calm airborne glide variometer (`computeVariometerCue`): strictly silent when grounded (`aglM <= 15 m`) or in calm level cruise (`-1.4..+0.6 m/s`), rising softly in pitch during climb (`520..1,040 Hz`), disabling pulse cadence (`pulseHz = 0`) under `prefers-reduced-motion`.
2. **`apps/web/src/audio-compass/boot.ts` & `apps/web/src/flags/audio-compass.ts`:**
   - Thin lazy flag shell (`bundle-diet.test.ts` 3/3 PASS) mounting WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant pill & collapsible drawer positioned cleanly at `top: 12px; right: 184px` (zero overlap with `Share | Saved`, `.aw-bottom-left` `Walk|Fly`/`TIME`, `COMPASS`, `RING`, `PERFORMANCE`, and `PRIVACY`).
   - Collision-free **`Alt+Shift+8`** (`Digit8`) with full `#5106` guards + paired capture-phase `Escape` close (yielding to open modal dialogs), polite `aria-live` bearing & landmark captions, `arcward:audio-soundscape-cue` forwarding, live `a11y-settings` (`mono`, `effectsGain`, `reducedMotion`, `prefers-reduced-motion`) sync, 120 Hz-safe `>= 50 ms` climb-rate window, Clean View `.aw-clean` auto-hide, ref-counted `<style>`, `window.__arcwardAudioCompass`, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`)
- `biome check apps/web/src/audio-compass apps/web/src/flags/audio-compass.ts`: PASS (`5` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node Vitest (`audio-compass`, `bundle-diet`, `flags`, `flag-hub/catalog`): PASS (`4/4` files, `14/14` tests)
- `@arcward/web` Chromium Vitest (`chromium-isolated` `audio-compass.browser.test.ts`): PASS (`1/1` file, `1/1` test)
- `vite build apps/web`: PASS (`1,435` modules, `2.72 s`)
