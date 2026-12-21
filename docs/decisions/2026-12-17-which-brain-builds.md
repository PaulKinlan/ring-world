# Which brain does sidekick building

- Status: accepted
- Date: 2026-12-17
- Decided by: Paul (2026-12-19)

## Context
Choice WC2 in `docs/reviews/2026-12-17-wishcraft-prompt-building-comparison.md`. Options:
(a) on-device only, small builds; (b) on-device for commands, a hosted model through our
Worker for builds with a per-player daily cap and a cost meter (recommended); (c) bring your
own brain only.

## Decision
(b). Good builds and layout scripts need a strong model; the per-player daily cap (count and
cost) is enforced by the server in D1, paired with a cost meter in the sidekick panel.
On-device stays the default for every non-build command.

## Consequences
- Tasks `collector-build-brain` (#7200) and `web-sidekick-cost-meter` proceed.
- The `SidekickBrain` interface in design 77 §5 continues to support on-device, hosted, and
  bring-your-own brains behind `?flags=sidekick-build`.
