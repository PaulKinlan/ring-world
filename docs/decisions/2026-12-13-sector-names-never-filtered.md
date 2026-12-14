# Sector names are never filtered for rude words

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (choice card in the "Get ready for launch" project thread)

## Context
`2026-12-08-rude-sector-names-before-release` deferred this to launch preparation.
About 1 generated sector name in 4,000 contains a short rude word across syllable
boundaries (`docs/questions/2026-12-08-rude-sector-names.md`). The options were a
frozen deny-list with a skip table, or never filtering.

## Decision
Never filter. Sector names stay exactly as the syllable encoding generates them.

## Consequences
- No deny-list or skip table to freeze or maintain; `encodeSector`/`decodeSector` do
  not change, so no pre-launch link moves for this reason.
- The launch checklist item is closed by this record.
- Player-chosen names are a separate matter and still go through reporting and
  moderation (`docs/tasks/launch-player-reports.md`).
