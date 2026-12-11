# Sidekicks keep working on the server after you leave

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul

## Context
Choice SK5 in `docs/design/39-ai-sidekicks.md`: run only while the tab is open for now (the
recommendation), or design server running now.

## Decision
Design it now. When the tab closes, a `SidekickDO` (Durable Object per sidekick) takes over
the queued jobs and runs the deterministic behaviours with no language model, then hands the
result back as an op log when the owner returns (section 7 of 39).

## Consequences
- Needs a lease so only one copy of a sidekick runs, caps on time and CPU, and cost metrics.
- Private `/r/` worlds stay offline unless the owner opts in for a hand-off; only the task
  area's edits are uploaded and kept private to that sidekick.
- On `/w/` the DO writes through `RegionShardDO` as an agent author.
- Pulls some shared-world infrastructure forward; tasks stay behind `?flags=sidekick` and do
  not displace M3.
