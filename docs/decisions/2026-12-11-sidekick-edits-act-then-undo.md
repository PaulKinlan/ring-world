# Sidekick edits act at once and are always undoable

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul

## Context
Choice SK3 in `docs/design/39-ai-sidekicks.md`: act at once with undo (the recommendation),
ask before every dig or build, or show a ghost preview then confirm.

## Decision
Sidekicks start digging and building as soon as they understand the command. Every change is
an authored op (`agent:sidekick:<owner>:<n>`) that "undo that" or the sidekick panel can roll
back.

## Consequences
- Undo by author (task and op ids) is required in sim digging and building before sidekick
  edits ship.
- Shared-world rules still apply: protected zones, claims and agent rate limits can refuse a
  task, and the sidekick says why.
