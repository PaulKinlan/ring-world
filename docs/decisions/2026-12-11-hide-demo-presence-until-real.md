# Hide the presence panel on the default page until presence is real

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 15:50 UTC, on a card in the thread "Audit gaps and brainstorm new ideas" (option "Hide until presence is real"); proposed by Claude Code (Fable 5.2)

## Context

The default page's presence panel lists explorers ("3 explorers at hi-bas, 296 km",
"Presence 10") from the deterministic demo feed, because no live presence server is deployed
(`docs/reviews/2026-12-11-gap-audit-and-ideas.md`, issue #4852). A visitor is told other
people are on the ring when nobody is.

## Decision

The presence panel and its explorer counts leave the default page until shared worlds have a
live presence server. Not chosen: keeping the panel with a "preview" label; leaving it as it is.

## Consequences

- Issue #4852 is the work: nothing on a bare `/` or `/r/` visit may show demo explorers.
- The demo feed stays available behind a flag for development and tests.
- When real presence ships (M4), turning the panel back on by default is its own small pull
  request that names this record.
