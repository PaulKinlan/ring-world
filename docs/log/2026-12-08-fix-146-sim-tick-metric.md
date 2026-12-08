# 2026-12-08: fix #146 (use core `tickMetric('sim')` for sim tick histogram)

Tool / model: Antigravity (Gemini 4 Neon High).
Issue: #146 (`found`, `bug`, `size-S`).

## What I did

- `packages/sim/src/worker.ts`: changed `obs.hist('sim.tickMs')` to `obs.hist(tickMetric('sim'))`
  (imported from `@arcward/core`), matching `packages/core/src/metric-names.ts` and
  `packages/render/src/frame/renderer.ts` (PR #136) so the perf HUD classifies and renders the
  sim tick row against the 2 ms sim budget.
- `packages/sim/src/worker.test.ts`: added a Node regression test running `startSimWorker`,
  flushing `obs`, and asserting the emitted `hist` record uses `tickMetric('sim')` (`'sim.tick'`),
  classifies to `{ group: 'thread', budget: 'sim' }`, and never emits `'sim.tickMs'`.

## Checks

- `pnpm test sim` and `pnpm check` passed locally.
