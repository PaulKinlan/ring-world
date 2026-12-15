# Session Log: Share `playbackStats.underrunEvents` Poller Per `BaseAudioContext` (`#5374`, `#6166`)

- **Date:** 2026-12-15
- **Branch:** `antigravity/fix-audio-shared-underrun-poller`

## Goal

Deduplicate `playbackStats.underrunEvents` polling across the 11 `@arcward/audio` engines that share one `BaseAudioContext` by replacing per-engine `setInterval(pollUnderruns, ...)` timers with a single ref-counted shared underrun monitor per `BaseAudioContext` in `packages/audio/src/lifecycle.ts`.

## Plan

1. Add a ref-counted `WeakMap<BaseAudioContext, ...>` underrun monitor helper in `packages/audio/src/lifecycle.ts` that runs at most one `setInterval` per active `BaseAudioContext`, emits `audio.underruns` / `audio.underrun` (`source: 'context'`) once per hardware underrun delta, exposes a per-attachment baseline reader (`underruns` / teardown cleanup), and clears the interval when the last engine detaches.
2. Migrate all 11 callers (`start.ts`, `ambience/start.ts`, `building/start.ts`, `chimes/start.ts`, `fauna/player.ts`, `footsteps/start.ts`, `soundscape/start.ts`, `survival/start.ts`, `system-space/player.ts`, `transit/start.ts`, `weather/start.ts`) onto the shared monitor while preserving per-handle `.underruns`, `.stats().underruns`, `NaN`/shrink sanitization, and teardown safety.
3. Add fake-timer unit tests in `packages/audio/src/lifecycle.test.ts` verifying 2+ engines on one `BaseAudioContext` emit 1 `audio.underrun` event per glitch (not N), independent per-handle counts, and 0 leaked timers after detach.
