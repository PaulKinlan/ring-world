# Merges wait for the automated review, with a 15 minute limit

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR2)

## Context
Question `docs/questions/2026-12-08-rr2-review-before-merge.md`, from finding 2 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
A pull request is ready to merge when checks pass, the automated review has posted, and every review thread is answered (fixed, or declined with a reason). If the review has not arrived 15 minutes after the last push, it may merge. Docs-only pull requests are exempt. One catch-up task goes through the 23 review comments that arrived after merge on pull requests 41, 42, 45, 49 and 54, shared contracts first.

## Consequences
Merges take a few minutes longer. The planning thread creates the catch-up task and applies the rule when merging; `AGENTS.md` step 9 is updated to say so.
