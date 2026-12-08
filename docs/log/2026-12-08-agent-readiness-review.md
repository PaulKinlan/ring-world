# 2026-12-08: agent readiness review

Tool: Claude (Fable 5.2), asked by Paul for an independent second opinion on whether
other agents can pick up work quickly and independently, and what will go wrong.

## What I did
- Read the plan, `AGENTS.md`, `docs/design/09`, the task files, the CI workflows and `tools/check`.
- Went through issues #10 to #61, pull requests #1 to #61, all 79 workflow runs and the
  review comments.
- Wrote `docs/reviews/2026-12-08-agent-readiness-review.md` (new folder `docs/reviews/`,
  one dated file per review) and six question files, RR1 to RR6, in `docs/questions/`.
- Put RR1 to RR6 to Paul as multiple-choice cards.

## What I learned
- `main` is failing: `packages/address` round-trip test times out when all packages run together.
- 23 review comments on pull requests 41, 42, 45, 49 and 54 arrived after merge and are unanswered.
- `main` is unprotected; merge queues are not available to personal-account repos.
- All claimed issues show `PaulKinlan` as assignee, so claims do not identify the agent.

## Left unfinished
- No fixes were made, by design. The planning thread acts on Paul's answers.
- I could not read repository secrets, so I do not know whether the Cloudflare secrets exist.
- I did not run the test suite.
