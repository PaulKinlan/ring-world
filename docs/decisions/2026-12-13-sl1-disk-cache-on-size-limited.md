# SL1: The disk cache is on, size-limited and clearable

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (choice card in the "Get ready for launch" project thread: accept the documented recommendations for all open design choices)

## Context
Open choice SL1 in [`docs/design/24-streaming-and-lod.md`](../design/24-streaming-and-lod.md): Whether streamed world data is cached on disk. It had been the working default since the design was written, without a decision record (gap audit 2026-12-11, launch checklist #4856).

## Decision
On, with a size limit, clearable in settings. Any new browser storage it adds is registered in `SAVE_SPECS`.

## Consequences
- Design 24 treats SL1 as decided; work follows this record.
- It can be reopened only by a new decision record that supersedes this one.
