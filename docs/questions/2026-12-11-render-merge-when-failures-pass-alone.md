# Merge render changes when every test that failed passes on a re-run alone?

- Status: answered (see ../decisions/2026-12-12-render-merge-when-failures-pass-alone.md)
- Asked: 2026-12-11 20:15 UTC by Claude Code (Fable 5.2), thread "Build the HDR sky", as a card
- Answered: Paul, 2026-12-12 00:13 UTC: "Yes, for all render changes"

## Context

A full `pnpm check` in a cloud container fails a changing set of `packages/render` browser
tests (mostly GPU time budget tests and time-outs on the software GPU under load). Four
full runs on 2026-12-11 failed 9, 4, 9 and 10 files with little overlap; each failed test
passed when its file was run alone on the same commit, and on clean main (#4976).
AGENTS.md says never merge on a check that skipped failures.

## Options

1. Yes, for all render changes (recommended): merge when each test that failed in the full
   check passes alone on the same commit, with the failures named in a comment.
2. Yes, for the HDR sky only.
3. No, fix the flaky tests first.
