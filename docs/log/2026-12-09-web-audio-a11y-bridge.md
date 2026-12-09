# 2026-12-09 — Wire live Accessibility & Comfort audio controls and earned-moment WCAG captions HUD bridge (`Closes #1537`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1537` (`docs/design/25-audio.md`, `docs/design/30-accessibility.md`)

## What changed
- **`apps/web/src/audio/a11y-bridge.ts`** & **`apps/web/src/audio/a11y-bridge.test.ts`**:
  - Added a zero-dependency runtime bridge (`readStoredAudioA11yPreferences`, `normalizeAudioA11yPreferences`, `subscribeAudioA11yPreferences`) that hydrates persisted `arcward.a11y.v1` preferences safely and listens for live updates on both `arcward:a11y-settings-change` and hydration `arcward:a11y-settings` events with audio-field deduplication (ignoring unrelated visual-only changes) and idempotent `stop()` teardown.
  - Kept zero eager `@arcward/ui` runtime imports in `apps/web/src/flags/audio-*.ts`, while asserting exact constant parity with `@arcward/ui`'s `A11Y_SETTINGS_STORAGE_KEY`, `A11Y_SETTINGS_EVENT`, `A11Y_SETTINGS_CHANGE_EVENT`, and `AUDIO_SOUNDSCAPE_CUE_EVENT` in unit tests.
- **`apps/web/src/flags/audio-soundscape.ts`** & **`apps/web/src/flags/audio-soundscape.test.ts`**:
  - Hydrated initial `volume` and `mono` on first-gesture start and wired live `arcward:a11y-settings-change` updates into both `SoundscapeAudioHandle` (`0.6 * ambienceGain`, `mono`) and `FootstepAudioHandle` (`0.55 * effectsGain`, `mono`), cleaning up listeners on dispose.
- **`apps/web/src/flags/audio-ambience.ts`** & **`apps/web/src/flags/audio-ambience.test.ts`**:
  - Hydrated initial `volume` (`0.6 * ambienceGain`) and `mono` on startup and wired live updates into `AmbienceAudioHandle`, cleaning up listeners on dispose.
- **`apps/web/src/flags/audio-stings.ts`**, **`apps/web/src/flags/audio-stings.test.ts`**, & **`apps/web/src/flags/audio-soundscape.browser.test.ts`**:
  - Hydrated initial and live `uiGain` (`0.7 * uiGain`), `musicGain` (`0.65 * effectsGain`), and `mono` into `StingPlayer`.
  - Forwarded earned-moment captions onto `arcward:audio-soundscape-cue` (`AUDIO_SOUNDSCAPE_CUE_EVENT`) alongside `arcward:audio-sting-caption` (`AUDIO_STING_CAPTION_EVENT`) so `[data-panel="audio-captions"]` displays discovery, dawn, and arch-reveal captions live — even pre-gesture or when `effectsGain === 0` (muted).

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `biome check apps/web`: PASS (`298` files, `0` issues)
- `@arcward/web` `typecheck` (`tsconfig.json` + `tsconfig.node.json`): PASS
- `@arcward/web` Node Vitest (`src/audio/a11y-bridge.test.ts`, `src/flags/audio-{ambience,soundscape,stings}.test.ts`): **4/4 files, 19/19 tests PASS** (`686 ms`)
- `@arcward/web` Chromium isolated (`src/flags/audio-soundscape.browser.test.ts`): **1/1 file, 2/2 tests PASS** (`1.92 s`)
