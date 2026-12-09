# 2026-12-09 — Harden `@arcward/input` capture, bindings, and gamepad guards

- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-input-capture-bindings-guards`

## What changed

1. **`packages/input/src/bindings.ts`**
   - Hardened `compileBindings()` against nullish `b`, prototype-inherited action properties (`Object.hasOwn`), and non-array iterable strings (`Array.isArray`, preventing `'Space'` from splitting into `['S','p','a','c','e']`), and made `VIRTUAL_CODES` lookup prototype-safe via `Object.hasOwn()`.
2. **`packages/input/src/gamepad.ts`**
   - Made `padCode()` integer-bounds-checked (`0..PAD_CODES.length-1`) so prototype keys like `'toString'` / `'constructor'` return `'PadtoString'` instead of `Array.prototype.toString`.
   - Guarded `shapeStick()` against nullish `out`.
3. **`packages/input/src/capture.ts`**
   - Fixed prototype lookup in `setVirtualAction()` via `Object.hasOwn(VIRTUAL_CODES, action)`.
   - Guarded `onLookingChange()` and `onTouchStick()` against non-function listeners.
   - Isolated throwing `onPublish`, `lookingListeners`, and `stickListeners` callbacks (iterating over snapshots) so a throwing subscriber never aborts `releaseAll()`, `onLockChange()`, or `stop()`.
   - Guarded non-thenable `requestPointerLock()` returns on both `{ unadjustedMovement: true }` and plain fallback calls.
   - Guarded nullish `buffer`/`opts`/`doc.querySelector` in `startInput()` and isolated every teardown step in `stop()`.
4. **`packages/input/src/{bindings.test.ts,gamepad.test.ts,input.browser.test.ts}`**
   - Added Node and Chromium browser regression tests covering all guards above.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/input exec tsc --noEmit`: PASS
- `pnpm exec biome check packages/input/src`: PASS (10 files, 0 issues)
- `pnpm --filter @arcward/input exec vitest run --project node`: PASS (**3/3 files, 24/24 tests PASS**, `155 ms`)
- `pnpm --filter @arcward/input exec vitest run --project chromium-isolated`: PASS (**2/2 files, 69/69 tests PASS**, `2.03 s`; `1000 events = 0.575 ms` vs `2 ms` budget, `gamepad poll (2 pads) = 0.36 us` vs `0.1 ms`, `1000 touch pointermove = 0.615 ms`).
