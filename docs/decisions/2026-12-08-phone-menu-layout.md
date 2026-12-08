# Phone layout: what sits where, and the privacy notice behind the Menu

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card, 2026-12-08 16:27 UTC: "Behind Menu with a dot"); proposed by Claude Code (Opus 5.5), task ui-mobile-layout (#382)

## Context

Task `ui-mobile-layout` folds the laptop panels behind one Menu button on phones so both
thumb zones (the lower 60% of the left and right thirds) hold only the touch controls. The
task fixes the Menu (top right) and the survey readout (top centre); a few placements were
left open.

## Decision

- Onboarding hints sit at the bottom centre, inside the middle third, between the thumbs
  (top centre in portrait, where the touch pad is wider than a third).
- Toasts show at the top centre on a phone, not the bottom.
- The sheet slides in from the right as a modal dialog in one or two columns: Ring, Time,
  Mode, Share, Quality, Privacy (and the HUD and errors in development builds).
- Quality in the sheet is two buttons, Low and High, which reload with `?q=`; neither
  pressed means the automatic choice.
- The first-run privacy notice ("telemetry is on") lives in the sheet like everything
  else. While it is unread, the Menu button carries a dot and its label says a notice is
  waiting. The alternative is to show the notice over the game on first run on phones.

## Consequences

The play area on a phone is clear from the first frame. A first-time phone player sees
the telemetry notice only if they open the Menu, which is weaker than the laptop's open
card (decision `2026-12-08-telemetry-on-by-default`). Changing this is a few lines in
`packages/ui/src/panels/mobile-menu/panel.ts`.
