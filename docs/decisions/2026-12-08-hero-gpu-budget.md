# A 12 ms GPU budget for the hero tier

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude (Opus 5.5), for Paul to accept or change

## Context
The 8 ms GPU line in `docs/design/08-performance-and-observability.md` was set for the
integrated-GPU laptop. With the hero tier (decision `2026-12-08-visual-quality-tiers`),
the full look runs on faster cards at 1440p. CPU work (simulation, render preparation,
UI) runs on other threads in parallel with the GPU.

## Decision
The laptop tier keeps 8 ms of GPU per frame at 1080p output. The hero tier gets 12 ms at
1440p output, split per pass as in `docs/design/34-rendering-pipeline.md`.

## Consequences
`contract-render-hifi` adds the hero numbers to `core/budgets.ts`. Benchmarks report both
tiers. If Paul prefers a tighter hero budget, effects move down a tier rather than the
laptop tier losing anything.
