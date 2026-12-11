# 2026-12-11: play controls together on the right (#4827)

Paul's decision (card, 2026-12-11): Walk / Fly / Craft move under the Tools
dock on the right, and the tool panels (Stamp Kit, Builder Kit, Dig brush)
open directly beneath them. Ring, Time, Journal and hints stay on the left.
Rule: a panel opens next to the control that opened it.

## Log

- Claimed #4827. Starting with a layout test at 1440x900 and 1280x720.
- Test first: `packages/ui/src/play-controls-layout.browser.test.ts` (1440x900 and 1280x720)
  failed on the old layout, then passed.
- Moved `mode`, `world-markings` and `building` to the `top-right` area with orders 5, 7, 8
  (panel files and `lazy.ts`). The Dig brush HUD docks after the mode row
  (`apps/web/src/digging/boot.ts`).
- Column cap: `mount.ts` publishes the bottom right corner's height as `--aw-br-h` through a
  ResizeObserver; CSS caps the right column above it. Builder Kit and the Dig brush shrink and
  scroll inside themselves (minimum 150 px); the dev-only Performance HUD gives way first.
- The Performance HUD's own height sum gained `--aw-rh-mode`. On a window at most 760 px tall
  with Craft instruments and the privacy notice both up, the Performance HUD hides: there is
  no room left for it.
- Older bottom-left rail tests in `layout-overlap.browser.test.ts` used mode / building as
  filler; they now use panels that still live there (weather, gear, journal).
- Paul accepted "one tool at a time" (card, 14:28 UTC). Draw now closes Dig and Build too.
- Phones: the Tools dock is not shown on a phone (Menu and touch pad only), and Walk / Fly is
  in the Menu, so the phone layout is unchanged. Checked at 390x844 and 844x390.
- Decision record: `docs/decisions/2026-12-11-hud-play-controls-on-the-right.md`.
- First full check on a779051 failed on two web browser tests: the Draw wayfinding test placed
  a stand-in Share box outside the column (fixed, it now sits in the column like the real one)
  and the known flaky net-worker test (#4838), which passed alone.
