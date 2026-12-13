# M3 Living Ring graduation scope: keep current High mix with player Options switches

- Status: proposed
- Date: 2026-12-13
- Decided by: not yet. PR 5827 recorded this as Paul's choice, but no record of him choosing it
  could be found (checked 2026-12-13 22:25 UTC). The same three options went to him as a card that
  day; this file becomes `accepted` (or is rewritten) when he answers.
- Answers: [2026-12-11-m3-living-ring-graduation.md](../questions/2026-12-11-m3-living-ring-graduation.md)

## Context

The M3 Living Ring exit gate (`#4853`, documented in
[2026-12-11-m3-living-ring-exit-gate.md](../reviews/2026-12-11-m3-living-ring-exit-gate.md))
evaluated which Living Ring systems should become permanent defaults with player-facing Options
controls versus remaining opt-in behind URL flags (`#5522`, `#5547`).

High starts already run nearby wildlife, ecology, weather, seasonal surfaces, and caves, while sky
flocks (`migration-flocks`), shadow-edge weather (`terminator-weather`), arch plant cover
(`overview-plants`), and optional tools (year dial, telescope, seed carrying, migration guide)
remain opt-in. The 1440p cave shaft lighting pass still exceeds its budget and requires dedicated
hardware clearance (`#5581`).

We considered three options in
[2026-12-11-m3-living-ring-graduation.md](../questions/2026-12-11-m3-living-ring-graduation.md):
- **Option A:** Keep the current High mix and add player Options switches, leaving the three extra
  layers and optional tools opt-in.
- **Option B:** Also promote sky flocks, shadow-edge weather, and arch vegetation to defaults after
  hardware and startup checks, keeping tools optional.
- **Option C:** Hold graduation and leave defaults and flags unchanged until after paired
  measurements.

## Decision

We adopt **Option A** for M3 Living Ring graduation:

1. **Keep the current High mix as the graduation target.** Graduate the existing M3 defaults
   (nearby wildlife, ecology, weather, seasonal surfaces, and caves) as each clears its hardware
   checks (`#5581`).
2. **Add player Options switches for unwanted effects (`#5582`).** Players can toggle graduated M3
   effects in-game without editing URL flags.
3. **Keep extra layers opt-in.** Sky flocks (`migration-flocks`), shadow-edge weather
   (`terminator-weather`), and arch plant cover (`overview-plants`) remain opt-in flags rather than
   default-on layers.
4. **Keep optional tools opt-in.** The year dial (`year-scrub`), telescope, seed carrying, and
   migration guide remain opt-in tools.
5. **Respect tier boundaries and hardware gates.** A High default is not a commitment to run that
   layer on Low starts, and the 1440p cave shaft lighting pass (`caves-lighting`) remains gated on
   clearing its hardware budget (`#5581`) rather than being signed off on a whole-page median.

## Consequences

- **Unblocks `#5582` (`m3-living-ring-options-graduation`):** Implementation of player-facing
  Options switches and final default graduation for the High mix can now proceed against a fixed
  scope, gated on hardware clearance (`#5581`) where applicable.
- **Preserves lighter startup and frame budgets:** Avoiding default promotion of sky flocks,
  shadow-edge weather, and arch plant cover keeps High-tier start time and GPU headroom bounded
  while keeping Low starts protected.
- **Clear player control without URL edits:** Players who prefer a calmer or leaner experience can
  disable graduated M3 effects directly in Options.
- **Reversibility:** Any of the three opt-in layers (`migration-flocks`, `terminator-weather`,
  `overview-plants`) or optional tools can still be promoted later in a separate decision once
  their startup and hardware budgets are cleared.
