# A render pull request may merge when every failed browser test passes on a re-run alone

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12 00:13 UTC, on a card in the thread "Build the HDR sky" (option "Yes, for all render changes"); proposed by Claude Code (Fable 5.2)

## Context

Question: `docs/questions/2026-12-11-render-merge-when-failures-pass-alone.md`. Issue #4976.

## Decision

When the only failing step of `pnpm check` is the `packages/render` browser tests, the pull
request may merge if every test that failed passes when its file is run alone on the same
commit. The check comment names each file that failed and says what the re-run showed.
Not chosen: the same for the HDR sky only; fixing the flaky tests first.

## Consequences

- This covers the render browser tests step only. Repo checks, typecheck, lint, Node tests,
  build and every other package's tests must pass as before. Read every step of the log,
  not only the test failures: PR 4977 was merged with a repo checks failure that was in
  the log and made main red (#5084).
- A test that fails again when run alone is a real failure and blocks the merge.
- One re-run alone per file; a test that needs more than a second attempt alone is named
  as such in the comment.
- #4976 stays open: the tests should still be made reliable under load.
- AGENTS.md should say this in its merge rules; that edit belongs to the planning thread.
