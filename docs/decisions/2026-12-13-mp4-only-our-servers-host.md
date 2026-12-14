# MP4: Only our Cloudflare servers host shared worlds

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (choice card in the "Get ready for launch" project thread: accept the documented recommendations for all open design choices)

## Context
Open choice MP4 in [`docs/design/22-multiplayer.md`](../design/22-multiplayer.md): Who can host shared sessions: only our Cloudflare servers, or also peer-to-peer sessions between friends. It had been the working default since the design was written, without a decision record (gap audit 2026-12-11, launch checklist #4856).

## Decision
Only our Cloudflare servers host: one code path, and moderation stays possible.

## Consequences
- Design 22 treats MP4 as decided; work follows this record.
- It can be reopened only by a new decision record that supersedes this one.
