# Docs drift pass: design 53 lap-kind status — 2026-12-12

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `d7495a4d..94ee790d`
(one merged PR: #5344, first-lap and journal entries timed on the ring clock, #5319).

## What I did

- Verified #5344 against the docs: `boot.ts` now waits for the first worker view on
  real-time rings and uses `ringNowS ?? timeS`, exactly design 61's rule ("anything
  that counts ... a lap ... uses ring time, never the preview"); the log's claims
  (13 first-lap tests, no shared view contract change) match the diff; task files
  `web-first-lap.md` / `sim-first-lap.md` make no clock-source claim that changed.
  No drift from #5344 itself.
- Found one pre-existing stale status claim in the same area:
  `docs/design/53-first-lap.md:3` said "Still to do: a `lap` journal kind (#4964)",
  but #4964 closed COMPLETED 2026-12-11 via `23a4cd3c` (PR #4999) and the kind exists
  (`packages/sim/src/journal/types.ts:41`, `catalog.ts:33`, tests). Filed #5359 and
  replaced the clause with "The `lap` journal kind landed in #4999 (2026-12-11)."
  The rest of the status line (proposed design, flag, built tasks) is untouched.

## What I checked

- `gh issue view 4964` → CLOSED/COMPLETED 2026-12-11T18:18:39Z; `git log -S "'lap'"`
  on journal types names `23a4cd3c`.
- `pnpm check` on the committed tree (recorded on the PR).

## Left unfinished

Nothing for this finding.
