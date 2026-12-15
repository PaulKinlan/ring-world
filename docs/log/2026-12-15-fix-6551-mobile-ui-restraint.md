# 2026-12-15 — Fix #6551: Mobile UI restraint & a11y polish

- **Issue:** `#6551` (`found`, `bug`, `size-S`, `Refs #5374`)
- **Author:** `[antigravity render-terrain]`
- **Branch:** `antigravity/fix-6551-mobile-ui-restraint`

## Goal

Eliminate mobile-shell and First Light overlap/clutter and improve coarse-pointer accessibility:

1. **`apps/web/src/mobile/shell.ts`:**
   - Make `.aw-mobile-hint` dismissible (`button.aw-mobile-hint-dismiss`, `44×44 px` target, `pointer-events: auto` while keeping `.aw-mobile-hint` itself `pointer-events: none`) and auto-hide after `PORTRAIT_HINT_AUTO_HIDE_MS` (`8_000 ms`, configurable via `portraitHintHideMs`, `0` disables).
   - Start the auto-hide timer only after `.aw-mobile-start` is dismissed so the player actually sees the rotate hint after tapping Start.
   - Add `.aw-mobile-hint[hidden] { display: none; }` so the author `display` value does not override the UA `[hidden]` attribute, plus `@media (prefers-reduced-motion: reduce)` and `forced-colors: active` styling.
   - Add `.aw-mobile-start` to all 5 Clean View (`.aw-clean`) hide selectors (zero `!important`).
   - Dispatch `arcward:mobile-start-dismissed` on `doc` when `.aw-mobile-start` is clicked and removed.
2. **`apps/web/src/flags/mobile-shell.ts`:**
   - Wire `startSharedAudio` via `peekSharedAudioGestureContext()` into both `installMobileShell` calls (`configure` and `apply`) so tapping Start resumes an already-created suspended shared `AudioContext` inside the user gesture without eagerly constructing/leaking a new `AudioContext` when audio is muted or disabled.
3. **`apps/web/src/first-light/boot.ts`:**
   - Defer showing `.aw-first-light` and starting its timer/sequence (`startedAtMs`) while `.aw-mobile-start:not([hidden])` is present (watching `doc.body` via `MutationObserver` and listening for `arcward:mobile-start-dismissed`).
   - Offset `.aw-first-light` below `.aw-mobile-hint:not([hidden])` under `@media (max-width: 640px)` (`top: max(76px, calc(env(safe-area-inset-top, 0px) + 76px))`) before the `.aw-oneill-pill` rule (`144px` still takes precedence when both are visible).
   - Bump `.aw-fl-dismiss` from `36×36 px` to `44×44 px` under `@media (max-width: 640px)`.
4. **Tests:**
   - Update/add Node and Chromium assertions across `governor.test.ts`, `first-light.test.ts`, `shell.browser.test.ts`, `first-light.browser.test.ts`, and `minimal-hud.browser.test.ts` (including `844×390` landscape overlap checks).

## Verification

- Pending Stage 1 off-GPU check (`pnpm check --strict --browser=none`) and Stage 2 Chromium check (`pnpm check --strict`).
