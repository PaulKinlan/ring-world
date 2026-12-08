# World generator stays at version 1-dev until public release

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Decision 0008 promises that links keep working once the game is public. P5 in the
implementation plan asked whether to version the generator before that.

## Decision
`GEN_VERSION` is `1-dev` until public release. The generator may change freely; golden
tests still pin its output, and any change updates them in the same PR with a reason.

## Consequences
Links made before launch may break. Versioning with old code paths kept starts at launch.
