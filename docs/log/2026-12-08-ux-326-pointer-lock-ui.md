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

Pending check run.
