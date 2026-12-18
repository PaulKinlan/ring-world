# Which brain does sidekick building

- Status: proposed
- Date: 2026-12-17
- Decided by: waiting for Paul (card WC2)

## Context
Choice WC2 in `docs/reviews/2026-12-17-wishcraft-prompt-building-comparison.md`. Options:
(a) on-device only, small builds; (b) on-device for commands, a hosted model through our
Worker for builds with a per-player daily cap and a cost meter (recommended); (c) bring your
own brain only.

## Proposed decision
(b). Good builds and layout scripts need a strong model; the cap is enforced by the server.
On-device stays the default for every non-build command.

## Consequences if accepted
- Tasks `collector-build-brain` and `web-sidekick-cost-meter` proceed.
- If (a) or (c) is chosen instead, those two tasks close as not planned and the brain
  interface in design 77 §5 still works with the chosen brain.
