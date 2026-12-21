# Build a WebGPU compatibility level

- Status: accepted
- Date: 2026-12-20
- Decided by: Paul, 2026-12-20 18:59 UTC, on a card in the thread "Plan and schedule all W and G ideas" (option "Build it anyway"); proposed by Claude Code [claude], who recommended "not now"

## Context

Choice RM1 of design 50. A week of data (`docs/log/2026-12-18-week-of-compat-and-pressure-data.md`)
found no visitor that compatibility mode would have rescued. Question:
`docs/questions/2026-12-18-compat-level.md`.

## Decision

Build it: the five tasks drafted in `docs/perf/2026-12-compat-audit.md`. Not chosen: not
now, keeping the probe; dropping the idea and the probe.

## Consequences

- Tasks `render-compat-flat-either`, `render-compat-device-limits`,
  `render-compat-depth-copy`, `render-compat-level`, `web-compat-level-offer`, in the ideas
  schedule (wave 28), under the six-at-a-time rule.
- Flag `compat-level`, off by default until Paul has seen it.
- The machines it can reach today are mostly older Android phones; Linux is not covered.
