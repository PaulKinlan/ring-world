# 2026-12-15: Eliminate `85 ms` / `197 ms` `boot-shared` `DOMWindow.onkeydown` multi-`AudioContext` LoAF (#6669)

Closes #6669 · Refs #5374

## Why

Live production LoAF telemetry on `arcward.app` (`build: b69878b8eef6`, bare default-flags URL `/r/renbun-perfo/...?t=0.225&look=125,8.3&class=small`) recorded a **213 ms Long Animation Frame** (`blockingMs: 151 ms`, `forcedStyleDuration: 0`) on the first `keydown` event, containing **three separate `DOMWindow.onkeydown` scripts in `boot-shared-*.js`** (`85 ms + 74 ms + 38 ms = 197 ms` JS) firing back-to-back in a single keypress.

Tracing all `30` source modules bundled into `boot-shared-*.js` confirmed that `apps/web/src/audio/gesture-unlock.ts` is the sole module in `boot-shared` that registers `DOMWindow.onkeydown` listeners. While `#6334` and `#6611` consolidated `audio-director`, `audio-soundscape`, `audio-stings`, `audio-ambience`, and `underground-caves` behind the single ref-counted `SharedAudioGestureHub`, default-on and feature audio bridges still bypassed the hub, each registering its own `DOMWindow.onkeydown` listener and synchronously calling `new AudioContext()` on the exact same first keypress:

- `apps/web/src/fauna/boot.ts` (default-on `living-ring`) -> `attachDeferredAudioGestureUnlock` -> `createFaunaAudioController` -> separate `new AudioContext()`
- `apps/web/src/building/audio.ts` (default-on `world-objects`) -> `unlockAudioContextOnGesture` -> separate `new AudioContext()`
- `apps/web/src/transit/audio.ts` (default-on `world-objects`) -> `unlockAudioContextOnGesture` -> separate `new AudioContext()`
- `apps/web/src/craft/audio.ts`, `apps/web/src/weather/boot.ts`, `apps/web/src/artifacts/boot.ts`, and `apps/web/src/survival/audio.ts` -> each registered separate `unlockAudioContextOnGesture` listeners and constructed separate `AudioContext` instances.

In addition, `unlockAudioContextOnGesture` did not skip non-activating `Escape` keys or held repeat `keydown` events (`ev.repeat === true`).

## What Changed

- **`apps/web/src/audio/gesture-unlock.ts` (599 LOC):**
  - Skipped non-activating `Escape` and held repeat (`ev.repeat === true`) `keydown` events inside `onGesture`, avoiding unnecessary synchronous unlock work during Escape dismissal and held movement keys while preserving genuine user activation keys and pointer/touch events.
  - Extended `createAudioGestureUnlock(where, enabled, opts?)` with per-target `WeakMap<AudioUnlockEventTarget, SharedAudioGestureHub>` lookup (`opts.target`) and programmatic `trigger()` (synchronous fanout via `programmaticDepth`, while DOM `pointerdown`/`touchend`/`click`/`keydown` events always fan out asynchronously via `enqueueAudioPostUnlock`).
- **`packages/audio/src/fauna/player.ts` & `packages/audio/src/craft/player.ts`:**
  - Added optional `ownsContext?: boolean` (default `true`) on `CreateFaunaAudioControllerOptions` and `CreateCraftAudioControllerOptions` so controllers borrowing the shared `AudioContext` via lazy `createContext` tear down only their own AudioWorklet/GainNode on `dispose()` without closing the shared `AudioContext` under active siblings.
- **`apps/web/src/fauna/boot.ts`, `apps/web/src/building/audio.ts`, `apps/web/src/transit/audio.ts`, `apps/web/src/craft/audio.ts`, `apps/web/src/weather/boot.ts`, `apps/web/src/artifacts/boot.ts`, & `apps/web/src/survival/audio.ts`:**
  - Routed live browser gesture unlock through the single ref-counted `SharedAudioGestureHub` (`createAudioGestureUnlock` + `releaseUnlockedAudioContext`) while preserving existing injectable test hooks (`createAudioController`, `createAudio`, `createAudioContext`/`createAudioHandle`, `createController`, `startChimeAudioFn`).
  - Kept the single `new AudioContext()` + `ctx.resume()` synchronous inside genuine user activation turns (preserving iOS/Safari WebKit audio unlock), while fanning out every feature's audio startup asynchronously across `enqueueAudioPostUnlock` yielded slices (`0` synchronous subscriber work in `DOMWindow.onkeydown`), and preserving the shared `AudioContext` across ring swaps and partial feature teardown.
- **Tests (`apps/web/src/audio/gesture-loaf.test.ts`, `packages/audio/src/fauna/fauna.test.ts`, `packages/audio/src/craft/craft.test.ts`):**
  - Added multi-subsystem regression coverage verifying `1` passive `keydown`/`pointerdown`/`touchend`/`click` listener across `soundscape` + `fauna` + `building` + `transit` + `craft`, `0` work on `Escape` and `repeat: true` `keydown`, `1` synchronous `new AudioContext()` + `resume()` with `0` synchronous GainNode/AudioWorklet calls on genuine `KeyW`, safe partial teardown (`0` `close()` calls until the final borrower releases), and `ownsContext: false` safety in `@arcward/audio`.

## Measurements

- **Concurrent `DOMWindow.onkeydown` listeners in `boot-shared` (`soundscape` + `fauna` + `building` + `transit` + `craft`):** `5 -> 1` (**-80%**).
- **Synchronous `new AudioContext()` calls on first `keydown` across default-on bare `/` audio features:** `4 -> 1` (**-75%**, eliminating the stacked multi-context `85 ms + 74 ms + 38 ms = 197 ms` synchronous keypress stall and avoiding unnecessary concurrent hardware audio render threads).
- **Production build & chunk sizes (`worklet-dist.test.ts`):**
  - `boot-shared-*.js`: `67,896 B` raw / `23,773 B` gz9
  - `boot-shell-*.js`: `172,143 B` raw / `62,608 B` gz9
  - `boot-features-*.js`: `212,099 B` raw / `67,651 B` gz9 (ratchet `<= 78,000 B`)
  - `worklet-dist.test.ts`: passed (`build=1368ms`, `worklets=35`, `jsAssets=671`, `preloads=8`).
- **Targeted Node tests:**
  - `@arcward/audio` (`fauna.test.ts`, `craft.test.ts`): `2/2` files (`24/24` tests) passed.
  - `@arcward/web` (`gesture-loaf.test.ts`, `runtime-boot.test.ts`, `audio-director.test.ts`, `building/boot.test.ts`, `transit/audio.test.ts`, `transit/transit.test.ts`, `fauna/boot.test.ts`, `craft/audio.test.ts`, `craft/craft.test.ts`, `weather/boot.test.ts`, `artifacts/boot.test.ts`, `survival/audio.test.ts`, `survival/boot.test.ts`, `bundle-diet.test.ts`, `worklet-dist.test.ts`): `15/15` files passed.

## Verification

- **Stage 1 (`--strict --browser=none`, 0 Chromium) on `ad44ea267` (`origin/main@93213a761`):** `pnpm check passed on ad44ea267 in 36 s` (`24/24` repo checks, `7/7` affected tasks incl. `@arcward/audio` `101/101` / `603/603` & `@arcward/web` `474/474` / `2,897/2,897` Node tests, `bundle-budget: passed`).
- **Stage 2 (`pnpm check --strict` full browser suites) on `ad44ea267`:** `pnpm check passed on ad44ea267 in 110 s` (`@arcward/audio:test:browser` `15/15` files / `35/35` tests; `@arcward/web:test:browser` `chromium-isolated` `145/145` files / `506/506` tests + `copy` `22/23` files / `75/77` tests (`1` file / `2` tests skipped in copy mode); `0` failures, `0` reruns; `Workers Builds: arcward` `completed / success`).

