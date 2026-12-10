# 2026-12-10: iOS WebKit Retrying AudioContext Gesture Unlock (`Closes #4781`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch:** `antigravity/fix-4781-ios-audio-unlock`
- **Closes:** `#4781`

## Problem

Across `apps/web/src/`, Web Audio unlock listeners previously listened only on `pointerdown` and `keydown` and detached on the very first event — even when iOS Safari / WebKit left `AudioContext.state === 'suspended'` (or `'interrupted'`) on `pointerdown` (which WebKit does not treat as a reliable Web Audio activation because it may become a scroll gesture) or when lazy `import()` (`flags/audio-director.ts`, `flags/craft.ts`) invoked `unlock()` asynchronously outside the user activation turn. In `apps/web/src/fallback/boot.ts`, clicking "Listen to Soundscape" also deferred `acoustic.start()` onto a microtask (`Promise.resolve().then(...)`) instead of calling it synchronously inside the `click` turn.

## What Changed

1. **Shared iOS WebKit-safe gesture helper (`apps/web/src/audio/gesture-unlock.ts`):**
   - Exported `AUDIO_UNLOCK_GESTURE_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'] as const`, `getAudioContextCtor()` (`AudioContext ?? webkitAudioContext`), `isAudioContextSettled(ctx)`, and `unlockAudioContextOnGesture(onAttempt, opts)`.
   - Keeps passive retry listeners armed across `pointerdown`, `touchend`, `click`, and `keydown` until `ctx.state === 'running'` or `'closed'` (also subscribing to `statechange` while suspended/interrupted so listeners auto-detach as soon as the context resumes, and cascading `pointerdown -> touchend -> click/keydown` for opaque `void`-returning controllers).
   - Updated `createAudioGestureUnlock()` (used by `flags/audio-{ambience,soundscape,stings}.ts` and `flags/underground-caves.ts`) to reuse `unlockAudioContextOnGesture()` so a suspended post-`pointerdown` `AudioContext` retries `resume()` on `touchend`/`click`/`keydown` without constructing a second `AudioContext` or re-firing `onUnlock()`.
2. **Bare-`/` default-on flags & bridges:**
   - `apps/web/src/flags/audio-ambience.ts`: accepts `webkitAudioContext` via `getAudioContextCtor()`.
   - `apps/web/src/flags/audio-director.ts` & `apps/web/src/audio-director/boot.ts`: listen on all four gesture events; keep retry listeners active even after `initialGestureUnlocked: true` whenever `director.context` remains `'suspended'`/`'interrupted'`, separating one-time engine startup from repeatable `director.resume()` + `music.unlock()`.
   - `apps/web/src/flags/craft.ts` & `apps/web/src/craft/audio.ts`: listen on all four gesture events; wire `unlockAudioContextOnGesture` with `createContext` tracking (and retain retry listeners after `unlockOnAttach: true` until running or click/key).
3. **Sibling feature unlockers & fallback preview:**
   - Wired `unlockAudioContextOnGesture` (with `'suspended'`/`'interrupted'` retry where `ownedCtx` is visible) across `apps/web/src/artifacts/boot.ts`, `apps/web/src/audio-compass/boot.ts`, `apps/web/src/fauna/boot.ts`, `apps/web/src/system-space/audio.ts`, `apps/web/src/transit/audio.ts`, `apps/web/src/building/audio.ts`, `apps/web/src/survival/audio.ts`, and `apps/web/src/weather/boot.ts`.
   - `apps/web/src/fallback/boot.ts`: calls `acoustic.start()` synchronously inside `onAudioClick` (wrapped in `try/catch` to preserve error isolation) instead of deferring through `Promise.resolve().then(...)`.
4. **Tests:**
   - `apps/web/src/audio/runtime-boot.test.ts`: verifies iOS WebKit `pointerdown` (`'suspended'`) -> `touchend` (`'running'`) retry with single `AudioContext` and single `onUnlock` callback, `webkitAudioContext` fallback, `'interrupted'` -> `'running'` retry on `click`, and clean detachment of all four listeners.
   - `apps/web/src/audio-director/audio-director.test.ts`: verifies `initialGestureUnlocked: true` on a suspended `AudioContext` keeps retry listeners armed until `touchend` resolves `director.resume()` to `'running'`.
   - `apps/web/src/craft/audio.test.ts`: verifies `pointerdown -> touchend -> click` retry cascade and `unlockOnAttach: true` retry retention.
   - `apps/web/src/audio-compass/audio-compass.test.ts`: makes `FakeWin` mock handle `AddEventListenerOptions.capture` spec-compliantly.
   - `apps/web/src/fallback/fallback.test.ts`: verifies "Listen to Soundscape" invokes `acoustic.start()` synchronously inside the `click` turn.

## Verification

- `vitest --project node --repeats 5` on `src/audio/runtime-boot.test.ts` + `src/craft/audio.test.ts`: PASS (`11/11` × 5 in `1.17 s`).
- `pnpm check --browser=none --no-shared-browser`: PASS in `14 s` (`19/19` repo checks in `2.8 s`, `@arcward/web` `lint` `987` files `0` warnings, `typecheck`, `build`, `test:node` **`276/276` files / `1,565/1,565` tests** in `8.71 s`).
- Full uncached `[chromium-slot]` `pnpm check` (merged green `origin/main` `e94ac091e`): **`pnpm check passed on 663832c27 in 109 s`** (`19/19` repo checks in `3.1 s`, `@arcward/web` `lint` `989` files / `typecheck` / `build` / `test:node` **`278/278` files / `1,567/1,567` tests**, and uncached `@arcward/web:test:browser` `0` cached in `104.4 s`: `chromium-isolated` **`96/96` files / `257/257` tests** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`**).
