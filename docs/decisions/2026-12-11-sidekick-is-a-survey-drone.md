# The sidekick is a small flying survey drone

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul

## Context
Choice SK4 in `docs/design/39-ai-sidekicks.md`: a small flying survey drone (the
recommendation), a creature native to the ring, or no body.

## Decision
A sidekick is a small flying survey drone that follows you in the air and lands to dig and
build. Its look is Arcward's own.

## Consequences
- Movement reuses flight and craft physics; a render task adds the drone model (through the
  model pipeline), its working effects and the agent badge from 37.
