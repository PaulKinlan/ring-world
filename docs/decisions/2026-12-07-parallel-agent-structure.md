# The project is structured for many agents working at once

- Status: accepted (the requirement); the design in `../design/09-parallel-development.md` is proposed
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul wants many agents running on the project at the same time, without merge issues or long build and CI times. Iteration should be rapid.

## Decision
Small packages with fixed contracts, one thing per file, discovery instead of hand-edited registries, add-only logs and decisions, feature flags instead of long branches, and checks that run only for what changed, with a target of under 2 minutes for required checks.

## Consequences
More structure up front. Contracts in `core` need early care. Slow checks run after merge, so `main` can briefly hold a regression that the nightly run then reports.
