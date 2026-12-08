# 2026-12-08 input-touch-and-drag-look (#381)

Tool: Claude Code (Opus 5.5), from Paul's Ring World project thread "Add touch controls for phones".

## Goal

Paul asked (13:29 UTC) for simple controls to get around on his phone. This task adds a
floating left-thumb move stick, right-thumb drag-to-look, and Survey / Jump / Fly buttons,
plus unlocked mouse drag-to-look and keyboard look, behind `?flags=input-touch-and-drag-look`.

## Progress

- 13:37 UTC claimed #381; draft PR opened.
- 13:40-14:05 UTC built and tested everything below; PR #386 ready for review.

## What was built

- `@arcward/input` (`capture.ts`, `bindings.ts`): unlocked mouse/pen drag-to-look (4 px
  threshold, a quick click still takes pointer lock, a refused or missing lock never stops
  drag-look); dual-zone touch (left half: floating stick that follows a thumb past its edge,
  shaped with `shapeStick`; right half: drag-to-look at 1.4x); `touch-action: none` set and
  restored; keyboard-look actions and `keyboardLookBindings`; `setVirtualAction`,
  `isLooking`, `onLookingChange`, `onTouchStick`. Touch `pointerdown` calls
  `preventDefault`, so phones get no compatibility mouse events and never ask for pointer lock.
- `@arcward/ui`: `touch-controls` panel (Fly/Walk, Jump or Up, Down while flying, Survey;
  64-76 px round buttons; hidden unless the page wires `setVirtualAction`, and then only on a
  coarse pointer or after a touch is seen; draws the floating stick). Reticle follows
  `subscribeAiming`. Additive optional `UiApi` fields `setVirtualAction`, `subscribeAiming`,
  `subscribeTouchStick`.
- `apps/web`: `App.input`, `AppOptions.inputOptions` (drag-look and touch default off),
  `src/integration/touch-api.ts`, flag file `src/flags/input-touch-and-drag-look.ts`
  (`keyboard-look` in the flags selects the keyboard preset).
- Outside the owned list, two small edits: `apps/web/src/flags/ui-onboarding-and-privacy.ts`
  spreads `touchUiApi(app)` into the one `mountUi` call (the UI is mounted there, not in
  `integration/`), and `packages/ui/src/mount.browser.test.ts` lists the new panel.

## Checks and numbers

- `pnpm check` passes locally (input 73 tests, ui 79, web suite).
- 1,000 synthetic touch `pointermove` events: test guard 20 ms (budget 2 ms, AGENTS rule 9).
- Headless Chromium, Pixel 7 emulation at 915x412 landscape, `?flags=input-touch-and-drag-look`:
  left thumb moved the player (s 9 -> 7.87, u 0 -> 0.22 m) while the right thumb turned the
  view (yaw 3.14 -> 2.62 rad); reticle shown during touch look; canvas `touch-action: none`.

## Left for later

- On a phone in landscape the Ring, Time and Mode panels cover most of the left half, where
  the move thumb goes (and the floating stick draws under them). That is #382
  `ui-mobile-layout`; it should collapse or move them when touch controls are on.
- No real-phone check yet: #380 `bench-phone-report` is the planned way.

## Merge with PR 367 (14:15 UTC)

Antigravity's PR 367 (pointer-lock <-> HTML UI switching) merged first with its own unlocked
mouse/pen drag-to-look, on by default. On merging `main` this branch dropped its own
drag-look code and kept 367's (window-level pointer listeners, `DragLookOptions`), adding
only the `isLooking` notifications to it. Touch, keyboard look and virtual actions sit beside
it unchanged. `AppOptions.inputOptions` now defaults only `touch: false`, so desktop
drag-look stays as 367 shipped it.
