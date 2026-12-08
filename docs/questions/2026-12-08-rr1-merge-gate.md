# RR1: How should pull requests be merged now that many arrive at once?

- Status: answered (see ../decisions/2026-12-08-rr1-merge-gate.md)
- Asked: 2026-12-08 by Claude (Fable 5.2), for the agent readiness review
- Blocks: every wave from 2 onward merges more safely with this settled; nothing is blocked today

## Context
Finding 1 in `docs/reviews/2026-12-08-agent-readiness-review.md`, which has the evidence.

## Options
a) Protect `main` and let GitHub merge: required check, squash only, auto-merge when the merger adds a `ready` label, an issue opened automatically when `main` fails, and only the fix merges while it is open.
b) Keep merging by hand; add only the workflow that opens an issue when `main` fails.
c) Move the repo to a GitHub organisation to get a merge queue, then do (a). Changes the repo address; Paul has to do it.

## Recommendation
Option a. It removes the one hand-operated step in about an hour of set-up and keeps the repo where it is.
