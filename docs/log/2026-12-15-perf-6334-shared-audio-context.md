# 2026-12-15: Share one ref-counted `AudioContext` across `createAudioGestureUnlock` and `audio-director` (#6334)

## Why

Live production telemetry on `arcward.app` recorded a **389 ms Long Animation Frame** (`blockingMs: 337 ms`) on the first `pointerdown` inside `boot-shell`, caused by multiple `DOMWindow.onpointerdown` listeners (`183 ms`, `46 ms`, `44 ms` = `273 ms` JS) each calling `createAudioGestureUnlock()` (`apps/web/src/audio/gesture-unlock.ts`), constructing separate synchronous `new AudioContext()` hardware streams for `audio-soundscape`, `audio-stings`, `audio-ambience`, and `underground-caves` while `audio-director` (`packages/audio/src/bus/director.ts`) constructed yet another.

## Changes

- **`apps/web/src/audio/gesture-unlock.ts` (580 LOC, zero `@arcward/audio` dependency):**
  - Deduplicated `createAudioGestureUnlock()` behind a single module-scoped ref-counted `SharedAudioGestureHub` keyed by active `(target, AudioContextCtor)` and open context state (`state !== 'closed'`).
  - Only **one** set of passive `window` listeners (`pointerdown`, `touchend`, `click`, `keydown`) and **one** `new AudioContext()` + `ctx.resume()` execute on user activation regardless of how many concurrent audio flags are mounted, notifying all subscriber handles safely.
  - Added idempotent ref-counted release helpers (`releaseContext()`, `releaseUnlockedAudioContext()`, `peekSharedAudioGestureContext()`, `borrowSharedAudioGestureContext()`, `adoptSharedAudioGestureContext()`) so `ctx.close()` executes only once the final borrower and live handle release.
- **`apps/web/src/audio/{soundscape,stings,ambience}-boot.ts` & `apps/web/src/underground-caves/boot.ts`:** Replaced direct `closing.close()` teardown calls in `releaseAudio()` with `releaseUnlockedAudioContext(closing, gesture)` so suppressing `audio-ambience` or disabling one audio flag never closes the shared `AudioContext` under active siblings.
- **`apps/web/src/audio-director/boot.ts`:** Reuses an already-unlocked shared gesture `AudioContext` via `acquireSharedAudioContext(() => existingGestureCtx)` + `borrowSharedAudioGestureContext()` when available, or registers `director.context` via `adoptSharedAudioGestureContext()` when `audio-director` mounts before the first gesture, releasing its borrow cleanly on `stop()`.
- **Tests (`apps/web/src/audio/runtime-boot.test.ts`, `apps/web/src/skeleton/bundle-diet.test.ts`, `apps/web/src/audio-director/audio-director.test.ts`):** Added assertions covering single `window` listener & single `new AudioContext()` construction across 4 concurrent handles, safe partial teardown (`releaseUnlockedAudioContext` + suppressed ambience), bidirectional sharing with `attachAudioDirector`, and final `close()` on last release.

## Measurements (`@arcward/web build`, Node, on `origin/main@7932abd15`)

- Bare `/` cold-boot `index.html` + `7` modulepreloads: `247,498 B` raw / **`87,098 B` gzip9** (well under `102,000 B` `bundle-budget` ratchet, `bundle-budget errors: []`).
- Node unit suites (`9/9` files, `64/64` tests covering shared hub, partial teardown, suppressed ambience, and `audio-director` mount ordering): passed cleanly with `1` `AudioContext` construction and `1` `resume()` across concurrent audio handles.
