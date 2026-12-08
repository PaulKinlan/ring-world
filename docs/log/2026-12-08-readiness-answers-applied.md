# 2026-12-08: Paul's readiness answers applied to the plan, tasks and rules

Tool: Claude (Fable 5.2), the build-planning thread.

Paul answered the six questions from the readiness review
(`docs/reviews/2026-12-08-agent-readiness-review.md`, decisions `2026-12-08-rr1-...` to
`rr6-...`), and then said that deploys need no Cloudflare token: use the connector for
set-up and let Cloudflare build from git pushes.

## What changed

- **RR1 merge gate.** `.github/workflows/main-red.yml` opens and closes the `main-red`
  issue. AGENTS.md step 9 says how merging works. Wall-clock tests were dealt with in
  #68. Not done: the repository settings (auto-merge allowed, delete branches on merge,
  squash only, `main` protected with `check` required). Sessions cannot write
  repository settings; Paul has been asked.
  One change from the decision's wording: there is no workflow that merges on the
  `ready` label. A merge made by a workflow's own token does not start the Main
  workflow, so main would go unchecked. Instead the merger adds the label and turns on
  GitHub's auto-merge on the pull request, which merges as Paul.
- **RR2 review before merge.** AGENTS.md step 9. The catch-up on the 23 late comments
  is finished: #68 (41, 45), #72 (42), #76 (49), #70 (54), with every thread answered
  and resolved. Two pull requests (#63, #68) were merged with open threads by mistake
  (the merger counted unresolved threads with the wrong field); fixed in #79.
- **RR3 claims.** AGENTS.md step 2: assign, comment, draft pull request in 30 minutes.
- **RR4 real GPU.** Seven render task files and `walking-skeleton` have a "Needs a
  real GPU" section; `bench-harness` gains `pnpm bench --gpu-check <task>`.
- **RR5 skeleton and early deploy.** New task `walking-skeleton`; `deploy-pipeline`
  rewritten for Workers Builds and moved to wave 2 with no dependency on `app-shell`;
  `m1-integration` reduced to removing flags; `render-sky` is on the critical path;
  plan section 12 rewritten.
- **RR6 scope freeze.** The six plant tasks move to milestone M1.5 and
  `m1-integration` no longer waits for them (this reverses the wave change in #63).
  New M1 task `contract-gen-jobs`: the one breaking contract change before wave 2.
  Plan sections 1, 7, 8, 13, 15 and 18 updated.

## Cloudflare: what was checked

Through the connector, read-only: the account is reachable; Cloudflare's GitHub app
can read `PaulKinlan/ring-world` and detects `apps/collector/wrangler.jsonc`; the
Builds API has endpoints for repository connections, build configuration, triggers
and previews. Nothing was created. `deploy-pipeline` creates the databases, the
Worker and the connection.

## Left to do

Smaller findings 7 to 19 of the review (defaults accepted unless Paul objects) are
not in this change. Issues for `walking-skeleton` and `contract-gen-jobs`, relabel
the plant issues to M1.5, and update the `deploy-pipeline` and `m1-integration` issues.

## Later the same day: default test time limit raised

`main` went red twice from tests that are fine alone and slow when the whole workspace
runs at once on CI: the transport stress test (fixed in PR 113) and the ringspec
10,000-name test, which takes 1 s alone and took 5.6 s there, over Vitest's 5 s default.
`browserTest()` in `@arcward/testkit` now sets `testTimeout` and `hookTimeout` to 60 s for
every package that uses it, which is rule 9's "fail only at ten times the budget" applied
to the default limit. Packages with no Vitest config still have the 5 s default.
