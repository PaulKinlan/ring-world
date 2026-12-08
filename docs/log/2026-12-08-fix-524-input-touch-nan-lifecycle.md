# 2026-12-08 — Fix #524: `packages/input` touch release outside target, touch-to-`onMove` leak, non-finite guards, and teardown/Meta lifecycle

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #524 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-524-input-touch-nan-lifecycle`

## Scope & audit summary

Audited `packages/content/**` and `packages/input/**`:
- `packages/content/**`: reviewed `load.ts`, `schema-check.ts`, `physics.ts`, `life/load.ts`, and `water/load.ts` and ran `@arcward/content` tests (`3/3` files, `42/42` tests PASS) — audited clean, no concrete bugs found.
- `packages/input/**`: identified five concrete bugs in `packages/input/src/capture.ts` and `packages/input/src/gamepad.ts`, confirmed zero duplicate GitHub issues, filed `#524`, and fixed all five strictly inside `packages/input/src/**`.

## Changes made

1. **Window-level touch tracking (`packages/input/src/capture.ts`)**
   - Moved touch `pointermove`, `pointerup`, and `pointercancel` listeners from `target` to `win` (keeping `pointerdown` and `lostpointercapture` on `target`), matching `dragLook` and mirroring removal in `stop()`.
   - Prevents stuck left-thumb movement (`moveX`/`moveY`, `stick.active`) and stuck right-thumb `isLooking()` when `setPointerCapture` fails or a thumb releases over a HUD overlay / outside `target`.
2. **Exclude touch pointers from `onMove` (`packages/input/src/capture.ts`)**
   - Added `e.pointerType === 'touch'` early return in `onMove` so touch `pointermove`/`pointerrawupdate` never leaks `movementX`/`movementY` into `lookAccumX`/`Y` when `lookRequiresLock` is `false` (preventing left-thumb look drift and right-thumb double-application).
3. **Non-finite & degenerate-parameter guards (`packages/input/src/gamepad.ts`, `packages/input/src/capture.ts`)**
   - `shapeStick()` now zeros `out` when `x`, `y`, `deadZone`, `exponent`, or `Math.hypot(x, y)` is non-finite, `deadZone >= 1`, or `exponent <= 0`, and clamps negative `deadZone` to `0`.
   - `startInput()` sanitizes numeric options via `finiteOr()` and clamps `stickRadius` to `>= 1`.
   - `pollGamepads()` ignores non-finite gamepad axes and poll timestamps (`timeMs`).
   - `onMove`, `onDragDown`, `onDragMove`, `onTouchDown`, and `onTouchMove` ignore non-finite `movementX`/`movementY`/`clientX`/`clientY` instead of permanently poisoning cumulative `lookAccumX`/`Y`.
4. **Teardown lifecycle idempotency (`packages/input/src/capture.ts`)**
   - Added `if (stopped) return;` to both `setBindings()` and `stop()` so calling `setBindings()` after `stop()` does not mutate/publish and calling `stop()` twice does not double-publish or overwrite `target.style.touchAction` set by a newer handle.
5. **Preserve `Meta` (`Cmd`) shortcuts (`packages/input/src/capture.ts`)**
   - `onKeyDown` returns early when `e.metaKey` is set so browser/OS shortcuts (`Cmd+W`, `Cmd+C`, `Cmd+F`, `Cmd+Equal`, etc.) are not hijacked or left stuck down on macOS (where `keyup` is suppressed while `Meta` is held). `onKeyUp` remains active for keys held before `Meta`, and `ControlLeft` crouch / `Ctrl+WASD` continue to work.
6. **Regression tests (`packages/input/src/{gamepad.test.ts,touch.browser.test.ts,input.browser.test.ts}`)**
   - Added unit and browser tests for all five fixes and added `bubbles: true` to the synthetic touch budget test in `touch.browser.test.ts` so the 1,000-event touch benchmark exercises `onTouchMove` on `window`.

## Verification & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/input`: PASS (13 files, 0 issues)
- `tsc --noEmit -p packages/input/tsconfig.json`: PASS
- `@arcward/content test`: PASS (`3/3` files, `42/42` tests)
- `@arcward/input test` (Node + Chromium): PASS (`5/5` files, `79/79` tests in 2.66s)
  - 1,000 touch `pointermove` events: **0.95 ms** (budget: 2 ms)
  - 1,000 `pointerrawupdate` + key events: **0.770 ms** median (min 0.445 ms, max 1.095 ms; budget: 2 ms)
  - Gamepad poll (2 pads): **1.58 µs/poll** (budget: 100 µs)
- `pnpm check` (`TURBO_SCM_BASE=origin/main`): verified before opening PR (recorded in PR body).

## Left unfinished

None.
