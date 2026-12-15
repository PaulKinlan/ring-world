# Session Log: Share `playbackStats.underrunEvents` Poller Per `BaseAudioContext` (`#6471`, `#5374`, `#6166`)

- **Date:** 2026-12-15
- **Issue:** #6471 (`found,bug,perf,size-S`, refs `#5374`, `#6166`)
- **PR:** #6472 (`Closes #6471`, `Refs #5374, #6166`)
- **Branch:** `antigravity/fix-audio-shared-underrun-poller`

## Goal

Deduplicate `playbackStats.underrunEvents` polling across the 11 `@arcward/audio` engines that share a single `BaseAudioContext` so hardware underrun glitches emit `audio.underruns` / `audio.underrun` once per glitch (`source: 'context'`) instead of `N` duplicate telemetry records and `N` redundant `1 Hz` `setInterval` wakeups.

## Changes

- Updated [packages/audio/src/lifecycle.ts](../../packages/audio/src/lifecycle.ts):
  - Moved `UNDERRUN_POLL_MS` (`1000`) here (re-exported from [packages/audio/src/start.ts](../../packages/audio/src/start.ts)).
  - Added `readPlaybackUnderrunStats` (`try/catch`-safe host `playbackStats.underrunEvents` reader) and `createContextUnderrunTracker` backed by a ref-counted `WeakMap<BaseAudioContext, SharedContextUnderrunMonitor>`.
  - Runs at most one `setInterval` per active `BaseAudioContext` while `>= 1` engine is running, emits `obs.count('audio.underruns', delta)` and `obs.event('audio.underrun', { events: delta, total, source: 'context' })` once per hardware glitch, keeps per-handle `.underruns` synchronized, deduplicates synchronous `sync()` calls before the next interval tick, and clears + unregisters the timer cleanly when the last engine detaches.
- Migrated all 11 engine starters off per-engine `setInterval` pollers onto `createContextUnderrunTracker`:
  - `packages/audio/src/start.ts`
  - `packages/audio/src/ambience/start.ts`
  - `packages/audio/src/building/start.ts`
  - `packages/audio/src/chimes/start.ts`
  - `packages/audio/src/fauna/player.ts` (uses `.reset(c)` across lazy/restarted sessions)
  - `packages/audio/src/footsteps/start.ts`
  - `packages/audio/src/soundscape/start.ts`
  - `packages/audio/src/survival/start.ts`
  - `packages/audio/src/system-space/player.ts` (uses `.reset(c)` across lazy/restarted sessions)
  - `packages/audio/src/transit/start.ts`
  - `packages/audio/src/weather/start.ts`
- Expanded [packages/audio/src/lifecycle.test.ts](../../packages/audio/src/lifecycle.test.ts) with deterministic fake-timer unit & multi-engine integration tests verifying `1` timer and `1` `audio.underrun` emission per glitch across concurrent engines sharing a `BaseAudioContext`, partial stop continuity, synchronous `sync()` deduplication, and `0` leaked timers after full detach.

## Checks

- Stage 1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on pushed head.
