# 2026-12-15 — Fix #6552: Audio restraint on bare `/` (Refs #5374)

- **Role:** `[antigravity light]`
- **Issue:** #6552 (Refs #5374, #5273, #5231, #6305)
- **Branch:** `antigravity/fix-6552-audio-restraint` (from `origin/main@3d41e916f`)

## Summary of Changes

1. **Preserve `DEFAULT_CATEGORY_GAINS` in `audio-director` (`apps/web/src/audio-director/boot.ts`):**
   - Imported `DEFAULT_CATEGORY_GAINS` from `@arcward/audio` and multiplied `prefs.ambienceGain` / `prefs.effectsGain` / `prefs.uiGain` by `DEFAULT_CATEGORY_GAINS.<category>` inside `syncA11yToDirector`.
   - Previously, `syncA11yToDirector` passed raw `1.0` default accessibility sliders straight to `director.setCategoryGain`, overwriting the headroom-balanced defaults in `packages/audio/src/bus/types.ts` and running all 22 `audio-director` runtime engines `1.33×–2.63×` (`+2.5` to `+8.4 dB`) too hot.

2. **Suppress duplicate standalone weather audio under `audio-director` (`apps/web/src/weather/profiles.ts`, `apps/web/src/weather/boot.ts`):**
   - Added `subscribeAudioDirectorActive` in `apps/web/src/weather/profiles.ts` (matching the `audio/soundscape-boot.ts` and `audio/ambience-boot.ts` convention: `audio-director` flag, `data-arcward-audio-director="on"`, `__arcwardAudioDirector.getStatus().active`, and `arcward:audio-director-status` events with prototype-safe `Object.hasOwn` checks).
   - Skipped standalone `AudioContext` / worklet creation in `ensureAudio` (and aborted deferred post-unlock worklet startup) while `audio-director` is active, since `audio-director` already listens to `arcward:weather`, `arcward:weather-coupled`, and `arcward:weather-flash` to synthesize precipitation and thunder through its master bus.
   - Muted `setVolume`, `rainGain`, `thunderGain`, and suppressed `scheduleThunder` on live `arcward:audio-director-status` activation while keeping `WEATHER_FLASH_EVENT` dispatch and HUD captions intact; restored gains on deactivation and removed the listener on `stop()`.
   - Collapsed the inline `a11ySub`/`muteSub` wrapper closures in `apps/web/src/weather/boot.ts` to keep the file strictly within its frozen `967` LOC ratchet cap.

3. **Calm standalone Echo-Stones default volume (`apps/web/src/echo-stones/boot.ts`):**
   - Exported `ECHO_STONE_BASE_VOLUME = 0.35` (down from `0.85`, `-7.7 dB`, aligned with `#5273` standalone defaults such as `0.28–0.30`).
   - Passed `{ volume: ECHO_STONE_BASE_VOLUME }` to `createEchoStonePlayer` (whose internal default is `0.85`) and called `applyEchoVolume()` unconditionally on attach rather than skipping when `effectsGain === 1 && !muted`.

4. **Note on `fauna` (`apps/web/src/fauna/boot.ts`):**
   - During implementation inspection, verified `packages/audio/src/fauna/player.ts:41` already defaults `masterVolume` to `DEFAULT_FAUNA_VOLUME = 0.24` (calibrated in `#5273` and asserted in `packages/audio/src/mix-audit.test.ts:97-98, 151-162` with `faunaGain = 1`). Left `apps/web/src/fauna/boot.ts` unchanged rather than applying a duplicate `0.30` multiplier that would have dropped fauna to `0.072` (or raising `0.24` to `0.30`).

5. **Unit regression tests:**
   - `apps/web/src/audio-director/audio-director.test.ts`: asserts all 9 `AUDIO_BUS_CATEGORIES` match `DEFAULT_CATEGORY_GAINS` at boot, scale proportionally with `AUDIO_A11Y_CHANGE_EVENT`, and remain un-doubled at `DEFAULT_CATEGORY_GAINS.ambience` under `audio-soundscape` cross-ducking.
   - `apps/web/src/weather/boot.test.ts`: asserts suppression of standalone `createAudio` and `scheduleThunder` while `data-arcward-audio-director="on"` or `app.flags` includes `'audio-director'`, `WEATHER_FLASH_EVENT` preservation, live `arcward:audio-director-status` toggle, and listener cleanup on `stop()`.
   - `apps/web/src/flags/echo-stones.test.ts`: asserts `ECHO_STONE_BASE_VOLUME === 0.35`, initial `vol:0.35` on attach at default `effectsGain = 1`, and `vol:0.14` at `effectsGain = 0.4`.

## Verification (Stage 1 — off-GPU, `0` Chromium)

- Pending run of targeted Vitest files, Biome format check, and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`.
