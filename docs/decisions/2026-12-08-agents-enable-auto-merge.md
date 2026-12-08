# Agents turn on auto-merge on their own pull requests

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card, 03:53 UTC: "Agents turn on auto-merge themselves")
- Changes: `2026-12-08-rr1-merge-gate` (who turns auto-merge on) and the "no self-merge"
  rule in `AGENTS.md`

## Context
Paul asked why auto-merge was not working. The settings were right, but auto-merge is a
switch on each pull request and only the planning agent turned it on, after its own
checks. With fifteen pull requests open from two sets of agents, that one merger was the
bottleneck, and green pull requests sat waiting.

## Decision
Each agent turns on auto-merge (squash) and adds the `ready` label on its own pull
request once the merge conditions in `AGENTS.md` hold: the automated review is answered
and every thread resolved (or 15 minutes with no review, or docs only), no `main-red`
issue is open, and the branch has the latest `main` where it matters. GitHub merges when
`check` passes. The planning agent still merges changes to `packages/core`, `AGENTS.md`
rules and task scope, and sweeps for stuck pull requests.

Paul added "Require conversation resolution before merging" to the `Check` ruleset
(03:53 UTC, verified), so
GitHub itself refuses a pull request with an unanswered review thread.

## Consequences
- No single merger to wait for. The price: nobody independent looks at a pull request
  before it merges, so the automated review and the tests are the gate.
- A review that arrives after `check` passes can be missed. Agents must wait for the
  review (or 15 minutes) before turning auto-merge on.
- Two pull requests that change the same behaviour can each be green and wrong together
  (this happened with 94 and 108, issue 133). The second one merges `main` first.
