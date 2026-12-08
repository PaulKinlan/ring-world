---
id: mobile-integration
title: "Phones get touch controls and the phone layout without a flag"
milestone: mobile
wave: 8
package: apps/web
owns:
  - apps/web/src/skeleton/flags.ts            # the default list only
  - apps/web/src/skeleton/skeleton.browser.test.ts
  - apps/web/src/flags/input-touch-and-drag-look.ts
  - apps/web/src/flags/ui-mobile-layout.ts
  - apps/web/src/mobile/integration.browser.test.ts
  - demos/mobile-first-slice/**
depends_on: [input-touch-and-drag-look, mobile-shell, mobile-quality-tier, ui-mobile-layout, bench-phone-report]
critical_path: true
size: S
design: [26-input-and-devices.md, 31-onboarding.md]
---

## Goal

Paul opens https://arcward.app on his phone and can get around: no `?flags=`. The five
mobile tasks are merged, but touch controls and the phone layout still need flags. Make
them the default on coarse-pointer devices, and leave laptops exactly as they are.

## Consumes

Flags `input-touch-and-drag-look`, `ui-mobile-layout`, `mobile-shell`,
`mobile-quality-tier` as merged; `SKELETON_DEFAULT_FLAGS`; the `/bench/phone/` report.

## Produces

- `input-touch-and-drag-look` and `ui-mobile-layout` on by default. Each already acts only
  on coarse pointers or small screens for its touch parts; check that claim in a test
  rather than trusting it, and gate anything that does change a fine-pointer laptop
  (mouse drag-to-look is already default through PR 367 and stays).
- `?flags=no-<flag>` turns each off, as for the other defaults.
- One browser test that boots the real page as an emulated phone (844x390, touch, dpr 3,
  coarse pointer) with no flags and checks: the tap-to-start step shows; after it, a left
  touch drag moves the player and a right touch drag turns the view; the Menu button
  opens and closes and hands input back; no panel sits in a thumb zone; the fullscreen
  return button of `mobile-shell` is out of the right thumb zone (move it if it is not).
- The same test booted as a laptop: the layout and first frame match main before this
  change.
- `demos/mobile-first-slice/README.md`: the link, what works, what does not yet, how to
  send a phone report, and screenshots from the emulated phone.

## Steps

1. The phone and laptop tests first; watch the phone one fail on main.
2. The default list, and any gating or thumb-zone fixes the tests show are needed.
3. Check the preview URL in device emulation, then say on the pull request exactly what
   Paul should open and what to look for.

## Definition of done

Tests pass; desktop browser tests untouched and passing; `ui.update` and first-view budgets
unchanged on the bench scenes; the demo README is written. A real-phone check is asked of
Paul in the pull request, not required to merge.

## Out of scope

New controls, iPhone-specific fixes, gyro look, haptics, a settings screen.
