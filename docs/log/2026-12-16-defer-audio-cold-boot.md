# Deferring `soundscape-boot.ts` & `stings-boot.ts` Out of Cold Boot (`#6849`)

- **Task / Issues:** `#6849` (`Refs #5374`)
- **Date:** 2026-12-16
- **Branch:** `antigravity/defer-audio-cold-boot-6849`

## Summary

Deferred lazy attachment of `apps/web/src/audio/soundscape-boot.ts` and `apps/web/src/audio/stings-boot.ts` out of the cold-boot `/` graph while preserving full WCAG 2.2 AA captions parity:

1. **`apps/web/src/flags/audio-soundscape.ts` & `apps/web/src/flags/audio-stings.ts`:**
   - Mount eagerly via `mountLazyFlag(...)` when the flag itself (`audio-soundscape` / `audio-stings`) or `audio-captions` is explicit in `app.address.flags`, or when persisted `arcward.ui.audioCaptions === 'on'`.
   - On bare `/` with captions off/unset and no explicit audio flag, arm lightweight wakeup listeners and defer `import('../audio/soundscape-boot.ts')` / `import('../audio/stings-boot.ts')` until:
     - first user gesture (`gesture.onUnlock`, plus passive `AUDIO_UNLOCK_GESTURE_EVENTS` fallback when `AudioContext` is unavailable in headless/stub environments),
     - live captions enable (`document` `'arcward:audio-captions-change'` with `detail.enabled === true`), or
     - `sim.on('discovery')` (for `audio-stings`).
   - Continue buffering `sim` `view` (`timeS`), `artificialRepairs` (`repairedMask`), `onRingChange`, and `discovery` synchronously and flush them once attached; detach all wakeup listeners cleanly on wakeup or early `stop()`.
   - Keep `AUDIO_CAPTIONS_STORAGE_KEY` and `AUDIO_CAPTIONS_CHANGE_EVENT` string literals inline to preserve the `bundle-diet` prohibition against static `a11y-bridge.ts` flag imports.
2. **`apps/web/dev/default-boot-barrel.ts`, `apps/web/dev/default-boot-barrel.test.ts`, `apps/web/dev/rolldown-chunks.ts`:**
   - Removed `'src/audio/soundscape-boot.ts'` and `'src/audio/stings-boot.ts'` from `DEFAULT_BOOT_BARREL_MODULES` and verified both are asserted in the excluded barrel test list.
   - Removed `soundscape-boot` and `stings-boot` from `DEFAULT_MAIN_BOOT_RE` in `apps/web/dev/rolldown-chunks.ts` so Rolldown splits both into standalone lazy chunks outside `boot-features`.
3. **Tests (`apps/web/src/flags/audio-soundscape.test.ts`, `apps/web/src/flags/audio-stings.test.ts`):**
   - Updated the three pre-gesture caption tests in `audio-soundscape.test.ts` that previously relied on eager bare mount with captions unset to configure persisted `arcward.ui.audioCaptions = 'on'`.
   - Added unit coverage verifying bare `/` deferral until first gesture or `'arcward:audio-captions-change'` (`enabled: true`) and clean listener teardown on early `dispose()`.

## Cold-Boot Bundle Measurements (`pnpm --filter @arcward/web build`)

Measured off `origin/main` (`34bcbffdd`) vs. this branch:

- **Before (`origin/main@34bcbffdd`):**
  - `dist/assets/boot-features-CF47A9Gh.js`: `180.84 kB` raw | `56.97 kB` gzip
  - `soundscape-boot` & `stings-boot` were bundled inside `boot-features` (`0` separate lazy chunks).
- **After (`antigravity/defer-audio-cold-boot-6849`):**
  - `dist/assets/boot-features-8A2KmjYK.js`: `167.97 kB` raw | `52.67 kB` gzip (**`-12.87 kB` raw / `-4.30 kB` gzip**)
  - `dist/assets/soundscape-boot-BRmwCUAC.js`: `14.02 kB` raw | `5.72 kB` gzip (lazy chunk)
  - `dist/assets/stings-boot-BhcEEI1e.js`: `8.57 kB` raw | `3.59 kB` gzip (lazy chunk)

## Verification (Stage-1 Off-GPU, `0` Chromium)

- `pnpm --filter @arcward/web exec vitest run dev/default-boot-barrel.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/boot-gate.test.ts src/flags/audio-soundscape.test.ts src/flags/audio-stings.test.ts src/flags/audio-flags-safety.test.ts src/audio/runtime-boot.test.ts`: `7/7` files, `43/43` tests passed.
- `pnpm --filter @arcward/web test:node`: `479/479` files, `2922/2922` tests passed (`25.11s`).
- `pnpm exec biome check` on all 7 modified source/dev/test files: passed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: ran after final edit.
