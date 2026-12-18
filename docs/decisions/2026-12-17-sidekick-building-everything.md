# Sidekicks build things: the whole Wishcraft-inspired set

- Status: accepted
- Date: 2026-12-17
- Decided by: Paul (card WC1, 19:45 UTC)

## Context
Choice WC1 in `docs/reviews/2026-12-17-wishcraft-prompt-building-comparison.md`: how far to
take the ideas from wishcraft.world's prompt-to-build feature. Options were quick UX wins only,
let the sidekick build (recommended), everything, or notes only.

## Decision
Everything: job cards and streamed changes, blueprints made from our own parts with a `build`
behaviour, look-and-fix after a build, a blueprint library, sandboxed layout scripts
(QuickJS compiled to WebAssembly in its own worker), and a hosted brain with a cost meter and
a per-player daily cap. Designed in `docs/design/77-sidekick-building.md`, tasks
`sidekick-build` waves 57 to 60.

## Consequences
- All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) until an
  integration task turns it on.
- Builds use only catalogued parts and our own models, never free primitives, to keep the
  visual bar.
- The sandbox needs a QuickJS WebAssembly dependency (24-day age rule) and a design 70 cost
  check before it lands.
- Which brain does builds is choice WC2 (still open when this was written); the hosted-brain
  tasks wait for it.
