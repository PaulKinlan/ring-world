---
id: mobile-shell
title: "The page behaves on a phone: full screen, landscape, no stray browser gestures"
milestone: mobile
wave: 5
package: apps/web
owns:
  - apps/web/src/mobile/**
  - apps/web/index.html             # viewport and theme meta only
  - apps/web/public/manifest.webmanifest
depends_on: [app-shell, m1-integration]
critical_path: true
size: S
design: [26-input-and-devices.md, 31-onboarding.md, 14-threads-and-workers.md]
---

## Goal

First slice of mobile (Paul, 2026-12-08: "I have a pretty powerful device and I would like
some simple controls to get around"). Before any control works well, the page has to stop
behaving like a document on a phone: it fills the screen, stays in landscape when it can,
and the browser never scrolls, zooms, selects text or goes to sleep while you play.

## Consumes

The app's boot (`startApp`) and flag loader as merged. No other package changes.

## Produces

- `apps/web/src/mobile/shell.ts`: `installMobileShell(doc, opts): { dispose(): void }`,
  switched on only when the device has a coarse primary pointer (`matchMedia('(pointer: coarse)')`)
  or the flag forces it:
  - Viewport meta `viewport-fit=cover`, no user scaling; `overscroll-behavior: none`,
    `touch-action: none` on the canvas host, no text selection, no long-press callout or
    tap highlight, no double-tap zoom.
  - The canvas fills the visual viewport and follows `visualViewport` resize and
    orientation changes without a stale-size frame (one `resize` message per change).
  - A **Tap to start** step on coarse-pointer devices: one tap asks for fullscreen and, where
    the browser has it, a landscape orientation lock, starts audio, and holds a screen wake
    lock (re-acquired on `visibilitychange`). Each of the three may be refused; refusal is
    reported with `obs` and never blocks play.
  - Portrait is allowed: a small "turn your phone" hint, not a wall.
- `manifest.webmanifest` (name Arcward, `display: fullscreen`, `orientation: landscape`,
  theme colours from the UI tokens) so "Add to Home screen" opens without browser bars.
- Flag `mobile-shell` forces the shell on for desktop testing; `no-mobile-shell` turns it off.

## Steps

1. Tests first (browser, emulating a 844x390 touch device at dpr 3): no scroll or zoom from
   swipe, pinch or double tap on the canvas; the canvas matches the visual viewport after a
   rotation; refused fullscreen, orientation lock and wake lock each leave the game running
   and log one event; a desktop fine-pointer page is untouched.
2. The shell, then the manifest and meta.
3. Check on the preview URL in Chrome's device emulation; screenshots (landscape, portrait,
   after the tap) in the log.

## Definition of done

Tests pass; no main-thread task over 50 ms from a rotation; desktop boot unchanged (existing
browser tests pass untouched); checked on the preview URL with the flag. A real-phone check
is asked of Paul through `bench-phone-report`, not required to merge.

## Out of scope

Touch movement and look (`input-touch-and-drag-look`), panel layout on a phone
(`ui-mobile-layout`), choosing render quality (`mobile-quality-tier`), offline play and a
service worker, app stores.
