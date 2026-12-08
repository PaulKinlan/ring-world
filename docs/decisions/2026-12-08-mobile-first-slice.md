# Mobile gets a first slice now: touch controls on a powerful phone

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (13:29 UTC: "Can we add issues for mobile support. I have a pretty powerful device and I would like some simple controls to get around")

## Context
Decision `2026-12-07-minimum-hardware` (D7) put mobile "later", and design 26's open choice
I1 recommended building touch controls with mobile. M1 is live and Paul wants to walk
around it on his phone.

## Decision
A first mobile slice is built now, as five tasks under the milestone label `mobile`. It is
scoped to getting around on a powerful phone: walk, look, fly, survey. It is not a
commitment to low-end phones or to feature parity.

## Consequences
- I1 in design 26 is answered: (b), basic touch controls now.
- D7 stays as the hardware floor for budgets: laptops with integrated GPUs. Phones are
  best effort: they start at low quality and scale resolution to hold frame rate.
- Tasks: `input-touch-and-drag-look` (already written, now gets its issue),
  `mobile-shell`, `mobile-quality-tier`, `bench-phone-report`, `ui-mobile-layout`.
- **Phone browser checked first: Chrome on Android** (Paul, card, 2026-12-08 14:06 UTC).
  iPhone Safari gets whatever works without extra effort.
- **Control scheme: left thumb moves, right thumb looks** (Paul, card, 2026-12-08 14:06
  UTC): a stick appears where the left thumb lands, dragging on the right looks, small
  buttons for fly, jump and survey. This is what `input-touch-and-drag-look` specifies.
  Not chosen: two fixed on-screen sticks; tap where you want to go.
- Real-phone checks go through `bench-phone-report`: one link for Paul to open.
