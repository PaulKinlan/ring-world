# 2026-12-14: First-gesture AudioContext pile-up, underground-caves default-flag check, and post-import lazy flag yield (#6281)

## Context
Live production LoAF telemetry (`4a62ec472` / `0e59bc828`) after `#6239`, `#6241`, and `#6249` showed remaining main-thread stalls on:
- `boot-shell` `#document.onpointerdown` (`266 ms`) and `DOMWindow.onpointerdown` (`177 ms`)
- `web-world-screen-atlas` `import.then` (`168 ms`)
- `boot-shell` `Scheduler.yield.then` (`113 ms`)

## Changes
- **`apps/web/src/flags/underground-caves.ts`:** Added `hasAudioSoundscapeActive()` checking `app.flags`, `app.address.flags`, `data-arcward-audio-soundscape="on"`, `window.location.search`, and default-enabled `ui-onboarding-and-privacy` without `no-audio-soundscape` / `-audio-soundscape` opt-outs so bare `/` does not allocate a duplicate `AudioContext`.
- **`packages/audio/src/fauna/player.ts` + `apps/web/src/fauna/boot.ts` + `apps/web/src/audio/gesture-unlock.ts`:** Added `unlock({ deferStart })` + `startUnlocked()` on `FaunaAudioController`, added `attachDeferredAudioGestureUnlock()` in `gesture-unlock.ts`, and switched `fauna/boot.ts` from `{ target: doc, capture: true }` to `win ?? doc` with deferred worklet startup via `runAudioPostUnlock`.
- **`apps/web/src/audio/soundscape-boot.ts` + `apps/web/src/audio/stings-boot.ts`:** Routed `startSoundscapeAudio` / `startFootstepAudio` and `createStingPlayer` worklet/graph initialization through `enqueueAudioPostUnlock` when `AudioWorkletNode` is present.
- **`apps/web/src/audio-director/boot.ts`:** Split post-unlock engine startup from 5 waves of 4-5 engines into 11 waves of 1-2 engines per yielded slice.
- **`apps/web/src/world-screens/boot.ts`:** Deferred `ringSpecFromName('amber-reach', ...)` into lazy `getFallbackSpec()` and deferred `lastMergedRingKey` initialization out of top-level module evaluation and initial setup.
- **`apps/web/src/skeleton/frame-yield.ts`:** Added `yieldBeforeJob` support to `createBudgetedYieldQueue` and `yieldBeforeMount` / automatic `scheduler.yield()` deferral in `mountLazyFlag` for non-`'high'` priority flags.
- **`apps/web/src/audio/gesture-loaf.test.ts`:** Added 5 unit/regression tests covering all fixes above.

## Verification
- `node tools/check/src/cli.ts --skip-bundle-budget`: passed (`24/24` checks, incl. `max-loc` and `no-model-names`).
- `pnpm --filter @arcward/audio run typecheck` and `pnpm --filter @arcward/web run typecheck`: passed.
- `pnpm --filter @arcward/web exec vitest run --project node src/audio/gesture-loaf.test.ts src/audio/runtime-boot.test.ts src/skeleton/chrome-perf.test.ts src/flags/underground-caves.test.ts src/flags/audio-soundscape.test.ts src/flags/audio-stings.test.ts src/audio-director/audio-director.test.ts src/fauna/boot.test.ts`: `8/8` files, `62/62` tests passed (plus re-ran `src/audio/gesture-loaf.test.ts`: `5/5` passed cleanly after `FakeAudioWorkletNode` cleanup).
- `pnpm --filter @arcward/audio exec vitest run --project node src/fauna/fauna.test.ts`: `1/1` file, `9/9` tests passed.
- Full Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`) held until `[chromium-slot]` GPU timing on `#6261` finishes.
