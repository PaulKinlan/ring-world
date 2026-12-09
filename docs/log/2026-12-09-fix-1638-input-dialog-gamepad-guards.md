# 2026-12-09 — Fix #1638: `packages/input` open-dialog & hidden-tab gamepad/pointer/wheel/lock guards and finite `wheelAccum`

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1638
- **Branch:** `antigravity/fix-1638-input-dialog-gamepad-guards`

## What changed

1. **Gamepad suppression & release over open `<dialog>` / hidden tab (`packages/input/src/capture.ts`):**
   - In `pollGamepads()`, when `hasOpenDialog()` or `doc.visibilityState === 'hidden'`, releases any currently held `Pad*` buttons (`padMask`), zeroes `padMoveX`/`padMoveY`, resets `lastPollMs = -1` (preventing a `dt` camera jump on resume), publishes once if anything changed, and returns early.
2. **Open-dialog pointer/touch/mouse/wheel guards (`packages/input/src/capture.ts`):**
   - Guarded `onDragDown`, `onTouchDown`, `onMouseDown`, `onMove`, and `onWheel` with `hasOpenDialog()` (and guarded `onWheel` with `isEditable(e.target)` before `e.preventDefault()` so scrolling in fallback `<dialog open>` or editable inputs inside `target` is never hijacked).
3. **In-flight `requestPointerLock()` fallback & resolution guard (`packages/input/src/capture.ts`):**
   - Updated `dropIfBlocked` and the `{ unadjustedMovement: true }` rejection fallback in `requestLock()` to check `stopped || hasOpenDialog()` so an in-flight pointer lock cannot land or retry over a newly opened modal dialog.
4. **Consistent finite `wheelAccum` updates (`packages/input/src/capture.ts`):**
   - Routed `state.wheelAccum` mutations in `press()` (`speedUp`/`speedDown`), repeat `onKeyDown`, and `onWheel` through `addFinite()`.
5. **Chromium regression tests (`packages/input/src/input.browser.test.ts`):**
   - Added 2 tests verifying gamepad suppression/release over `<dialog open>` and hidden `visibilityState` without resume `dt` jump, pointer/touch/mouse/wheel blocking over `<dialog open>`, wheel over editable `<input>`, and in-flight `requestPointerLock()` fallback/resolution cancellation when a dialog opens.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p packages/input/tsconfig.json`: PASS.
- `./node_modules/.bin/biome check packages/input`: PASS (`13` files, `0` issues).
- `./node_modules/.bin/vitest run --root packages/input --project node`: PASS (`3/3` files, `22/22` tests, `355 ms`).
- `./node_modules/.bin/vitest run --root packages/input --project chromium-isolated`: PASS (`2/2` files, `67/67` tests, `2.72 s`; `1000 events = 0.525 ms`, `1000 touch = 0.685 ms`, `gamepad 2-pad poll = 0.38 us`).
