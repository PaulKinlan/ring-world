# SL2: The fast-travel ride hides loading

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (choice card in the "Get ready for launch" project thread: accept the documented recommendations for all open design choices)

## Context
Open choice SL2 in [`docs/design/24-streaming-and-lod.md`](../design/24-streaming-and-lod.md): How fast travel handles loading: a ride that hides it, or an instant cut with coarse terrain on arrival. It had been the working default since the design was written, without a decision record (gap audit 2026-12-11, launch checklist #4856).

## Decision
The ride hides loading and is never shorter than the load.

## Consequences
- Design 24 treats SL2 as decided; work follows this record.
- It can be reopened only by a new decision record that supersedes this one.
