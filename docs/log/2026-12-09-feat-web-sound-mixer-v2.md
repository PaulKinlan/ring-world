# 2026-12-09 — Sound Mixer v2: 1-Click Acoustic Preset Profiles & Live Engine Telemetry (`apps/web/src/sound-mixer/`)

**Author:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-sound-mixer-v2`

## What changed

- `apps/web/src/sound-mixer/model.ts`:
  - Added `SOUND_MIXER_PRESETS` (5 curated 1-click acoustic profiles):
    1. **Balanced Explorer** (`balanced`) — default reference mix matching `DEFAULT_SOUND_MIXER_STATE`.
    2. **Scenic Flight Focus** (`flight`) — crisp airflow & wide horizon ambience, softened footsteps.
    3. **Storm Immersion** (`storm`) — boosted Weather + Ambience buses for `?flags=weather-coupled`.
    4. **O'Neill Interior Acoustics** (`oneill`) — emphasized enclosed-cylinder reverb & interior resonance.
    5. **Quiet Night Study** (`study`) — gentle reduced-volume calm mix.
  - Added additive `preset: SoundMixerPresetId | 'custom'` on `SoundMixerState`, pure `detectSoundMixerPreset()`, `getSoundMixerPreset()`, and `applySoundMixerPreset()` (preserving `mono` & `muted`, seamless migration for older `localStorage` entries, automatic `'custom'` detection on manual slider edits).
  - Added `SoundMixerEngineChip` and `extractDirectorTelemetry()` reading live `habitat`, `traversal`, `storm`, and `muted` telemetry from `arcward:audio-director-status` or `bridge.getStatus?.()`.
- `apps/web/src/sound-mixer/boot.ts`:
  - Added live engine telemetry chips (*Habitat Reverb*, *Traversal*, *Storm Front*, *Master Live/Muted*), 5 curated 1-click preset buttons (`role="group"`, `aria-pressed`), and `role="status" aria-live="polite"` preset announcements inside the existing `?flags=sound-mixer` panel (zero new HUD pills, zero `innerHTML`, WCAG 2.2 AA `>= 4.5:1`, `#5106`-clean CSS, full idempotent `stop()`).
  - Added `applyPreset(id)` and `getTelemetry()` to `SoundMixerController`.
- `apps/web/src/sound-mixer/sound-mixer.test.ts` & `sound-mixer.browser.test.ts`:
  - Verified all 5 presets, persistence, `AudioDirector` bus gain sync, custom detection, live telemetry updates, `aria-live="polite"` announcements, and real Chromium WCAG 2.2 AA contrast (`>= 4.5:1`).

## Verification

- `node tools/check/src/cli.ts`: **15/15 PASS** (incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `exports`).
- `./node_modules/.bin/biome check apps/web/src/sound-mixer/`: **4 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**.
- `@arcward/web` Node Vitest (`sound-mixer`, `bundle-diet`, `flags`, `flag-hub/catalog`): **4/4 files, 17/17 PASS**.
- `@arcward/web` real Chromium (`--project chromium-isolated src/sound-mixer/sound-mixer.browser.test.ts`): **1/1 PASS (`10 ms`)**.
- `./node_modules/.bin/vite build apps/web`: **1,557 modules PASS (`1.26 s`)**.
