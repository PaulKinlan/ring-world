# 2026-12-08 mobile-shell (#378)

Tool: Claude Code (Opus 5.5), project thread "Make the game full screen on phones".
Task: `docs/tasks/mobile-shell.md`. Paul asked for mobile support on his (powerful) phone.

## What I did

- `apps/web/src/mobile/shell.ts`: `installMobileShell(doc, opts)`.
  - Viewport meta `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no,
    viewport-fit=cover`; page styles: `overscroll-behavior: none`, no selection, no
    long-press callout, no tap highlight, `touch-action: manipulation` on the page (no
    double-tap zoom) and `none` on the canvas. Safari's `gesturestart`, `dblclick`,
    `contextmenu` and multi-finger `touchmove` are cancelled too.
  - The canvas is `position: fixed` and sized to `visualViewport` on its `resize` and
    `scroll`, window `resize` and `screen.orientation` `change`. Writes are skipped when
    the size has not changed, so one rotation gives one ResizeObserver entry and so one
    `resize` message to render.
  - **Tap to start** (a full-page button): full screen (`navigationUI: 'hide'`), then a
    landscape lock (only once full screen is granted), an optional `startAudio` hook, and a
    screen wake lock that is taken again on `visibilitychange`. Each refusal or missing API
    is one obs event `mobile.refused {feature, result}`; `mobile.started` summarises. Play is
    never blocked: the button goes away on the tap whatever the browser allows.
  - Portrait: a small pill "Turn your phone sideways for the full view", `pointer-events: none`.
  - A full-screen button (middle of the right edge) appears if the player leaves full
    screen (Android back gesture).
  - Sound: nothing in the page starts `@arcward/audio` yet (it is behind `?flags=audio`), so
    the hook is there but unused. The tap gives the page sticky user activation, so a later
    `AudioContext.resume()` is allowed.
- `apps/web/src/flags/mobile-shell.ts`: installs the shell in `configure` (before boot, so
  the first resize message already has the right size) when the primary pointer is coarse,
  or always with `?flags=mobile-shell`. `?flags=no-mobile-shell` turns it off.
- `apps/web/public/manifest.webmanifest` (`display: fullscreen`, `orientation: landscape`,
  UI background colour) and `apps/web/public/icon.svg` (hand-written, a star in a tilted
  ring; needed for "Add to Home screen" to install). `index.html`: `viewport-fit=cover`,
  `theme-color`, manifest and icon links.

### Outside the task's `owns` (two lines, flagged in the pull request)

- `apps/web/src/skeleton/wire.ts`: `'mobile-shell'` added to `SKELETON_DEFAULT_FLAGS`. A flag
  file only runs when its flag is on, and the spec wants the shell on by default on touch
  devices with a `no-mobile-shell` off switch, which is exactly what the default list gives.
  The flag itself does nothing on a fine-pointer (desktop) page.
- `apps/web/src/skeleton/skeleton.browser.test.ts`: `'no-mobile-shell'` added to the plumbing
  tests' flag list, next to `no-ui-onboarding-and-privacy`, because those tests assert the
  page flags equal the link's.

## Checks

- `pnpm --filter @arcward/web typecheck`, `lint`, `test`: 86 + 39 (copy config) tests pass,
  12 of them new (`src/mobile/shell.browser.test.ts`): gestures cancelled, canvas follows
  the viewport with one ResizeObserver entry per rotation, portrait hint, the tap, each of
  full screen / orientation lock / wake lock refused leaves play running and logs exactly
  one event, wake lock re-acquired, dispose restores the page, flag on/off/forced, desktop
  untouched.
- Emulated phone (`2026-12-08-mobile-shell/phone-check.cjs`, Playwright Chromium, 844x390,
  dpr 3, `isMobile`, `hasTouch`, against `pnpm dev`):
  - `(pointer: coarse)` true, shell installed, canvas 844x390.
  - Swipe, two-finger pinch (raw touch events and `Input.synthesizePinchGesture`), double
    tap, long press: `scrollY` 0, `visualViewport.scale` 1, no selection, after each.
  - Control run with `?flags=no-mobile-shell`: the same pinch zooms the page to scale 5.
  - Tap: full screen granted, button gone. Rotate to 390x844: canvas 390x844, hint shown;
    back to landscape: canvas 844x390, hint hidden.
- Rotation cost: the shell's resize handlers plus the forced layout took **0.76 ms**. The
  container's software WebGPU makes 2.7 s main-thread long tasks every few seconds whether
  or not the phone rotates (4 s idle: one 2712 ms task; 4 s with a rotation: one 2829 ms
  task), so long-task counts here say nothing about rotation. A real-phone number comes from
  `bench-phone-report` (#380).
- Screenshots (`2026-12-08-mobile-shell/`): landscape before the tap, after the tap,
  portrait with the hint. The panels crowd a phone screen; that is `ui-mobile-layout` (#382).

## Left for others

- Touch movement and look: `input-touch-and-drag-look` (#381).
- Panel layout on a phone: `ui-mobile-layout` (#382).
- Real-phone check: `bench-phone-report` (#380).
- Wire `startAudio` once sound is on by default.
