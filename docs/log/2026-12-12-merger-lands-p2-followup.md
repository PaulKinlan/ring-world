# Merger-lands process: two P2 wording follow-ups — 2026-12-12

[fleet docs qwen4-max]. Follow-up to PR #5351 (merged 59c6f376), fixing the two
non-blocking P2 notes from the cross-family review
(pullrequestreview-6314546692) per AGENTS.md "A review comment arrives after the
merge. It is still yours."

## What I did

1. "Running the check": "Never merge on a check you did not run..." had no actor
   under the new process (the author never merges; the merger lands on the author's
   check). Now: "Never land on a check nobody ran on that commit, one on an older
   commit, or one that skipped failures." Same gate, actor-neutral.
2. Step 9's independent-review bullet now says the verdict is required "before the
   merger lands it, not before the author marks ready", matching the Ready row, so
   authors do not wait for a verdict before marking ready.

Wording clarifications of the accepted decision
`2026-12-12-merger-lands-reviewed-prs`; no new decision, no gate changed.

## What I checked

- `pnpm check` on the committed tree (recorded on the PR).
- Cross-family review on the follow-up PR; author stops at ready-for-review.

## Left unfinished

Nothing. The follow-up waits for the dedicated merger like any PR; main-red #5340
still blocks landing until its fix merges.
