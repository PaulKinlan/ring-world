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

- **Stage 1 (off-GPU, `d88d89435`):** `pnpm check --strict --browser=none` passed in `44 s` (`@arcward/web:test:node` `470/470` files, `2838/2838` tests); `@arcward/tool-check test` `31/31` files, `232/232` tests.
- **Part-1 review follow-up:** `@verifier` flagged that `begin()` in `apps/web/src/first-light/boot.ts` passed stale `activeSpec` instead of live `app.spec` on the deferred `!app.sim && app.started` path (where `app.ts:844` assigns `app.spec` without firing `onRingChange`). Switched `begin()` to `configureForRing(app.spec, true)`, simplified `offRing` to `if (stopped || !next || !startedSequence) return;`, and added a regression unit test in `apps/web/src/first-light/first-light.test.ts`.
- **Stage 2 browser catch & fix (`7193b81f4` -> next commit):**
  - `integration.browser.test.ts` timed out waiting for `.aw-mobile-full` because `startSharedAudio()` returned a headless `AudioContext.resume()` promise that stays pending without audio output, stalling `await Promise.all([wakeCall, audioCall])` before `refreshFullButton()`. Fixed by making `startSharedAudio()` fire-and-forget (`void Promise.resolve(ctx.resume()).catch(() => {})`, still invoked synchronously inside the tap gesture) and moving `refreshFullButton()` right after `await fsCall` in `apps/web/src/mobile/shell.ts`.
  - Updated `shell.browser.test.ts` to dispatch a non-bubbling `MouseEvent('click', { bubbles: false })` so the test isolates `mobile-shell`'s `startAudio` callback from the window-level gesture unlock hub, and uses a pending `resume()` promise to guard against regressions.
  - Updated `minimal-hud.browser.test.ts` so the `#6551` phone test enables `ui-mobile-layout` with CDP touch/device-metrics emulation at `390×844` and `844×390` (checking zero overlap between `.aw-first-light`, `.aw-mobile-hint`, `.aw-mobile-full`, `.aw-menu-btn`, and visible `#arcward-ui .aw-panel` elements, skipping ancestor/descendant pairs). Kept the fine-pointer desktop test at `1440×900` and `390×844` and filed `#6576` (`found,bug,size-S`, unassigned) for the pre-existing fine-pointer `ring-picker` vs `compass` overlap at `844×390` without `ui-mobile-layout`.
  - Targeted re-run (`shell.browser.test.ts` `22/22`, `integration.browser.test.ts` `3/3`) passed; full `pnpm check --strict` next.
