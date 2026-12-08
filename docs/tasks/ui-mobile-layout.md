---
id: ui-mobile-layout
title: "The overlay on a phone: one menu button, thumbs stay clear"
milestone: mobile
wave: 7
package: packages/ui
owns:
  - packages/ui/src/panels/mobile-menu/**
  - packages/ui/src/mobile-layout.ts
  - packages/ui/src/mobile-layout.browser.test.ts
depends_on: [ui-polish, ui-onboarding-and-privacy, input-touch-and-drag-look, mobile-shell]
critical_path: false
size: M
design: [26-input-and-devices.md, 30-accessibility.md, 31-onboarding.md, 33-visual-target.md]
---

## Goal

On a phone held in landscape the two bottom corners belong to the player's thumbs. The M1
panels (time, mode, ring, share, survey readout, hints) were laid out for a laptop. Fold
them behind one menu button and keep the play area clear.

## Consumes

The panel API, tokens and narrow-viewport grid from `ui-overlay`, `ui-polish` and PR 255;
the `touch-controls` panel and `UiApi.setVirtualAction` from `input-touch-and-drag-look`;
safe-area handling from `mobile-shell`.

## Produces

- A phone layout, chosen when the primary pointer is coarse and the short side is under
  500 CSS px: the survey readout top centre, a single **Menu** button top right
  (44x44 CSS px or larger), everything else inside the menu as a sheet: time of day, ring
  class and New world, Share, quality, telemetry notice.
- Opening the menu pauses look and movement capture (touches go to the sheet) and closing
  it gives them back; it never leaves a stuck stick.
- Thumb zones (the lower 60% of the left and right thirds) hold nothing but the touch
  controls. A test fails if any other panel's box enters them at 844x390, 932x430 or
  740x360.
- Onboarding hints on a phone show touch wording ("left thumb moves, right thumb looks")
  instead of keys, once, and never cover the thumb zones.
- Respects `env(safe-area-inset-*)`, 200% text, `prefers-reduced-motion`, and screen
  readers (the sheet is a dialog with a focus trap and a labelled close).

## Steps

1. Tests first (browser, three landscape sizes and one portrait): the thumb-zone rule;
   every M1 control is reachable through the menu; menu open and close hands input back;
   axe checks pass; `ui.update` stays within its 1 ms budget.
2. The layout switch, the menu panel, the touch wording.
3. Flag `ui-mobile-layout`; screenshots at the three sizes in the log.

## Definition of done

Tests pass; the laptop layout is pixel-identical without the flag (existing workbench
screenshots unchanged); checked on the preview URL in device emulation with
`?flags=mobile-shell,input-touch-and-drag-look,ui-mobile-layout`.

## Out of scope

The touch sticks and buttons themselves (`input-touch-and-drag-look`), a full settings
screen, the atlas on a phone (`ui-atlas-and-waypoints` follows this layout later).
