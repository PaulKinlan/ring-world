# #326: Fast Pointer-Lock <-> HTML UI switching

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #326 (`accessibility`, `enhancement`)
- **Branch:** `antigravity/ux-326-pointer-lock-ui`
- **Contracts changed:** None (zero edits to `packages/core`).

## Summary of changes

1. **`@arcward/input` (`packages/input/src/bindings.ts`, `packages/input/src/capture.ts`, `packages/input/src/index.ts`):**
   - Added additive local actions `togglePointerLock` (default `['Tab']`) and `holdReleasePointer` (default `['AltLeft', 'AltRight']`) with zero snapshot button bits.
   - Pressing `Tab` (unmodified) while locked exits pointer lock programmatically (avoiding Chromium's `Escape` re-lock cooldown) and arms `canTabRelock` so a subsequent unmodified `Tab` from outside UI controls restores pointer lock immediately. First-load unlocked `Tab` (when `canTabRelock` is `false`), `Shift+Tab`, and modified `Alt+Tab`/`Ctrl+Tab`/`Cmd+Tab` are left untouched for browser and WCAG focus traversal. Pressing `Escape`, blurring, or hiding the tab clears `canTabRelock`.
   - Holding `AltLeft` / `AltRight` while locked programmatically exits pointer lock to peek/interact with the UI, requesting lock again on release (unless blurred, stopped, or focused inside an editable control).
   - Added scalar-tracked unlocked mouse/pen drag-to-look (`DragLookOptions`, enabled by default with `thresholdPx: 4`, `sensitivity: 1`, matching `docs/tasks/input-touch-and-drag-look.md`, zero per-event allocations). Dragging `>= 4 px` accumulates `lookAccumX/Y` without requesting pointer lock so the OS cursor stays free; a quick click (`< 4 px`) released on the target still requests pointer lock. Guarded `onMove` against double-counting during an active drag and cleared drag state on `pointercancel`, `lostpointercapture`, `pointerlockchange` (lock acquired), `blur`, `visibilitychange`, and `stop()`.
   - Guarded `requestPointerLock` / `exitPointerLock` for runtimes without Pointer Lock support and exposed both methods on `InputHandle` (`exitPointerLock()` also sets `canTabRelock = true`).

2. **`@arcward/ui` (`packages/ui/src/types.ts`, `packages/ui/src/mount.ts`, `packages/ui/src/style.ts`, `packages/ui/src/panels/controls-hint/panel.ts`):**
   - Added optional `isPointerLocked?()`, `exitPointerLock?()`, and `showLockHint?` fields on `UiApi`.
   - Added `pointerlockchange` syncing in `mountUi`: toggles `.aw-locked` on `.aw-ui` while locked (disabling panel pointer hover and subtly dimming panels to `opacity: 0.78`, kept at `1` under `prefers-contrast: more`), and reveals a quiet top-centered auto-fading hint (`Tab for cursor · Hold Alt to peek · Esc to exit`, fades after `3.5 s`), hidden immediately on unlock, in Clean View (`H`), when `showLockHint: false`, or when `?benchShot=1`.
   - Added auto-releasing panel hotkeys (`M`/`R` → `ring-picker`, `T` → `time`, `K` → `share`) outside typing targets and without modifiers: exits Clean View if active, calls `api.exitPointerLock()` (or `document.exitPointerLock()`), expands collapsed panels, and focuses the panel's primary interactive control. Pressing unmodified `Escape` (when not already handled by an inner control via `preventDefault()`, preserving `share` and `telemetry-notice`) blurs focus inside the overlay cleanly back to the world.
   - Updated `controls-hint` first hint (`FRESH_HINTS[0]`) to mention dragging or clicking to look and `Tab` freeing the cursor.

3. **`@arcward/web` (`apps/web/src/app.ts`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - Exposed `App.exitPointerLock()` forwarding to `input.exitPointerLock()` while running and wired it into `mountUi` so opening a panel via `M`/`R`/`T`/`K` enables instant `Tab` re-lock once focus leaves the overlay.

## Verification

- Caught & fixed in `45af8f2`: initial unhandled `Tab` / `Alt` presses were previously inserted into `held` even when `press()` returned `false`, suppressing a subsequent `Tab` release if no matching `keyup` arrived on `window`. `press()` now only inserts into `held` and increments `counts[a]` when an action is actively handled.
- `pnpm check` (`node tools/check/src/cli.ts && turbo run typecheck lint test --affected`): **9/9 Turbo tasks PASS** (`34.303s`).
  - Repo checks passed: `layers, imports, determinism, task files, wgsl`.
  - `@arcward/input`: lint clean (14 files), typecheck clean, **5/5 files, 56/56 tests** (`1000 events` median `0.495 ms`, min `0.460 ms`, max `0.550 ms` vs `2 ms` budget; `gamepad poll, 2 pads: 1.17 us per poll` vs `0.1 ms` budget).
  - `@arcward/ui`: lint clean (43 files), typecheck clean, **16/16 files, 71/71 tests** (`ui: 0.106 ms per update pass, 0.0070 ms per frame` vs `1 ms/frame` budget).
  - `@arcward/web`: lint clean (48 files), typecheck clean, isolated **13/13 files, 74/74 tests**, copy-fallback **4/4 files, 27/27 tests**.
- `pnpm --filter @arcward/web build`: built cleanly in `173ms` (`dist/assets/index-C-SUn2CZ.js` `106.10 kB`, gzip `39.83 kB`).

## Round-2 review fixes (Copilot PR #367)

- `packages/input/src/capture.ts`: guarded `onMove` on `dragPointerId !== -1` (instead of `dragging`) so pre-threshold displacement is never double-counted when `lookRequiresLock: false`. Added regression coverage in `packages/input/src/input.browser.test.ts`.
- `packages/ui/src/mount.ts`: checked `doc.pointerLockElement != null` (instead of `!== null`) in `syncLock` and `focusPanel` so runtimes lacking Pointer Lock support (`undefined`) stay unlocked with interactive panels.
- `packages/ui/src/mount.ts`: blurred any focused element inside `.aw-ui` immediately upon entering pointer lock (including when `cleanView` is active or `showLockHint` is `false`) so releasing `Alt` after clicking a panel button returns keyboard input to the world. Added regression coverage for both cases in `packages/ui/src/mount.browser.test.ts`.
