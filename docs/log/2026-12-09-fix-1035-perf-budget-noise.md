# 2026-12-09 main red #1035: timing checks failed at random on busy CI runners (planning thread)

- Main failed 12 runs in a row from 01:18 UTC with a different timing test each time:
  `apps/collector` `og/render-png.test.ts` (185 ms against 150), `packages/render`
  `world-markings/atlas.test.ts` (71 to 118 ms against 50, also #1033), `packages/worldgen`
  `life/placement/perf.browser.test.ts` (23.3 ms against 20). All three pass locally.
- Cause: each compared one timed run (or a best run scaled by a reference loop measured at
  a different moment) with a fixed limit, on 2-core runners running three turbo tasks.
- Fix: new layer-0 package `@arcward/perfkit` with `measureBudget`. Each round times the
  work and then a reference loop straight after it; the round is divided by that slowdown
  (1 to 6 times) and the best round is compared with 10x the budget. Unit tested with a
  fake clock, including that a real 30x regression on an idle machine still fails.
- The three tests now use it. It is a separate package because `@arcward/testkit`'s entry
  point imports Node modules, and deep imports are not allowed.
- Follow-up for whoever owns each package: move the other copies of the calibration loop
  (`worldgen/terrain/perf.browser.test.ts` and similar) onto `measureBudget`.
