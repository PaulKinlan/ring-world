# The HDR canvas change merges with three known render test failures noted

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:35 UTC, on a card in the thread "Build the HDR sky" (option "Merge with the three noted"); proposed by Claude Code (Fable 5.2)

## Context

Question: `docs/questions/2026-12-11-hdr-output-merge-with-known-failures.md`. Three
render browser test files fail on clean main in cloud containers (#4976), so `pnpm check`
cannot pass there for any pull request that changes `packages/render`.

## Decision

Pull request 4977 merges with those failures named in its check comment. Not chosen:
fixing the three tests first; holding for a real GPU check.

## Consequences

- This answers the question for 4977 only. It is not a standing rule: #4976 stays open,
  and a later render pull request that meets the same failures asks again or waits for
  #4976 to be fixed.
- Every other test must pass on the merged commit, and any failure outside those three
  files is re-run alone and must pass before the merge.
