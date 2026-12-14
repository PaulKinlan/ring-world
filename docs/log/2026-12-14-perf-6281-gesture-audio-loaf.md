# 2026-12-14: First-gesture AudioContext pile-up, underground-caves default-flag check, and post-import lazy flag yield (#6281)

## Context
Live production LoAF telemetry (`4a62ec472` / `0e59bc828`) showed remaining main-thread stalls on:
- `boot-shell` `#document.onpointerdown` (`266 ms`) and `DOMWindow.onpointerdown` (`177 ms`)
- `web-world-screen-atlas` `import.then` (`168 ms`)
- `boot-shell` `Scheduler.yield.then` (`113 ms`)

## Plan
- Fix `apps/web/src/flags/underground-caves.ts` to inspect resolved `app.flags` (and `no-audio-soundscape` / `-audio-soundscape`) rather than `window.location.search`, avoiding a redundant `AudioContext` when `audio-soundscape` is enabled via `defaultEnabled: true`.
- Route post-unlock worklet/graph startup in `apps/web/src/fauna/boot.ts` + `packages/audio/src/fauna/player.ts`, `apps/web/src/audio/soundscape-boot.ts`, and `apps/web/src/audio/stings-boot.ts` through `runAudioPostUnlock` / `enqueueAudioPostUnlock` and stagger `apps/web/src/audio-director/boot.ts` startup waves (1-2 engines per slice).
- Lazily initialize `FALLBACK_SPEC` in `apps/web/src/world-screens/boot.ts` and yield before non-critical `mountLazyFlag` callbacks in `apps/web/src/skeleton/frame-yield.ts` so `import()` evaluation and mounting do not stack onto one frame.
- Add targeted unit tests across all changed modules.

## Verification
- Pending implementation and checks.
