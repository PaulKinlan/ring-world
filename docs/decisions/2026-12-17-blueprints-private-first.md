# Blueprints are private first

- Status: accepted
- Date: 2026-12-17
- Decided by: Paul (card WC3, 19:45 UTC)

## Context
Choice WC3 in `docs/reviews/2026-12-17-wishcraft-prompt-building-comparison.md`: share
blueprints between players from the start, or keep them private until moderation covers them.

## Decision
Private first. A blueprint library belongs to one player (browser storage, then their
account). Sharing blueprints with other players opens only once player reports and moderation
(#5898) cover blueprints and the build red-team suite passes, in a later design.

## Consequences
- No public blueprint endpoint, no blueprint search across players, no blueprint names from
  other players anywhere in a brain's context.
- A blueprint already placed in a shared world is just building parts, seen by others like any
  other build.
