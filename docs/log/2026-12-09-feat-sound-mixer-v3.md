# 2026-12-09 — Sound Mixer v3 (`?flags=sound-mixer`): 5 1-Click Acoustic Mix Presets & Live Habitat / Option B Acoustic Status

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-sound-mixer-v3`
**Scope:** `apps/web/src/sound-mixer/{model,boot,sound-mixer.test,sound-mixer.browser.test}.ts`, `docs/log/2026-12-09-feat-sound-mixer-v3.md`

## What Was Built

Upgraded `?flags=sound-mixer` strictly inside `apps/web/src/sound-mixer/**` (zero edits to `apps/web/src/flags/sound-mixer.ts`, `packages/audio/`, `audio-director/`, `packages/core`, or `pnpm-lock.yaml`; zero new HUD pills; cold-boot-diet safe; preserving `#2950`'s exact `.aw-sm-root` `bottom: 14px / 68px / 108px` toast/captions-safe CSS & `Alt+Shift+4` byte-for-byte):

- **`apps/web/src/sound-mixer/model.ts`**:
  - Upgraded `SOUND_MIXER_PRESETS` to the 5 v3 1-click acoustic mix presets (`Explorer Balanced | Nature Focus | Calm Ambient | Cinematic Flight | Silent`), where `Silent` cleanly zeroes buses and mutes (`muted: true`) while applying any active preset cleanly restores audio (`muted: false`) and preserves `monoAudio`.
  - Added pure `resolveSoundMixerBandPairs(spec)` & `classifySoundMixerHabitatStatus(spec, pos)` resolving `Atmospheric` vs `Airless Vacuum — Silent` (`density <= 0.02`) and live wrap-safe O'Neill Option B strip labels (`Land Strip k/N` vs `Glass Window Strip k/N`, normalizing both even `bands: 6` and odd `bands: 3` identically to `3L+3W`).
- **`apps/web/src/sound-mixer/boot.ts`**:
  - Added live **Habitat Acoustic Status Strip** (`.aw-sm-habitat-strip`, `.aw-sm-atmo-pill`, `.aw-sm-strip-pill`) inside the existing mixer panel, subscribed cleanly to `app.sim?.on('view', ...)` with dirty-checked re-rendering and full teardown in `stop()`.
  - Added `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)` CSS rules (`#5106`-clean, zero `innerHTML`, WCAG 2.2 AA `>= 4.5:1`), keeping `#2950`'s exact `.aw-sm-root` `bottom: 14px; right: 372px;` and `68px`/`108px` toast/captions rules byte-for-byte.
- **`apps/web/src/sound-mixer/{sound-mixer.test,sound-mixer.browser.test}.ts`**:
  - Pinned all 5 v3 presets (incl. `Silent` -> `Explorer Balanced` mute/unmute round-trip), even `6` & odd `3` Option B `Land Strip 1/3` <-> `Glass Window Strip 1/3` live updates, `Airless Vacuum — Silent`, WCAG 2.2 AA contrast (`>= 4.5:1`), `@media (forced-colors: active)` / `@media (prefers-reduced-motion: reduce)`, `#2950` `14px -> 68px -> 108px -> 14px` toast/captions docking, capture-phase `Escape`, and clean `stop()`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **PASS (`4` files, `0` issues)**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (`0` errors)**.
- `./node_modules/.bin/vitest run --root apps/web --project node src/sound-mixer/sound-mixer.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (`4/4` files, `19/19` tests, `1.12 s`)**.
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`: **PASS (`1/1` file, `1/1` test, `18 ms`, full WCAG AA contrast + live Option B strip + `#2950` toast/captions checks)**.
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,743` modules, `3.22 s`)**.
- `node tools/check/src/cli.ts`: **PASS (`16/16`)**.
