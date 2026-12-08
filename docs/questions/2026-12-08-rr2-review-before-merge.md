# RR2: Should merges wait for the automated review?

- Status: answered (see ../decisions/2026-12-08-rr2-review-before-merge.md)
- Asked: 2026-12-08 by Claude (Fable 5.2), for the agent readiness review
- Blocks: the catch-up on 23 unanswered review comments, two of them in `core`

## Context
Finding 2 in `docs/reviews/2026-12-08-agent-readiness-review.md`, which has the evidence.

## Options
a) Yes, with a 15 minute limit: merge when checks pass, the review has posted and every thread is answered. Docs-only pull requests are exempt. One catch-up task clears the 23 open comments, contracts first.
b) No: keep merging at once, and turn late review comments into follow-up issues automatically.
c) Turn the automated review off and rely on tests and milestone reviews.

## Recommendation
Option a. The review costs minutes and is finding real defects in the files everyone builds on.
