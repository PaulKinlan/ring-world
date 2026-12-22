# Sidekick build behaviour (`sim-sidekick-build`, #7194)

Contributor: `[antigravity sim-sidekick-build]` (2026-12-19).

## Summary

Implemented the deterministic `build(blueprint, at)` and `modify(instance, step)` sidekick
building queue behind `?flags=sidekick-build` (requiring `sidekick` and active `building`)
under `packages/sim/src/sidekick-build/` per `docs/design/77-sidekick-building.md` §1–§4, §9–§10
and `docs/tasks/sim-sidekick-build.md`.

### Key files (`owns: packages/sim/src/sidekick-build/**`)

- `packages/sim/src/sidekick-build/contract-mirror.ts`: isolated temporary mirror of in-flight
  upstream contracts `#7187` (PR `#7210`) and blueprint validator/site-check `#7189` (PR `#7214`).
  Delete and swap imports to `@arcward/core` and `../blueprints/index.ts` once `#7187` and
  `#7189` merge onto `main`.
- `packages/sim/src/sidekick-build/types.ts`: shared constants (`SIDEKICK_BUILD_MAX_PARTS_PER_TICK = 8`,
  `SIDEKICK_BUILD_MAX_QUEUE = 16`, shared-world agent rate limits), behaviour/session/outcome types,
  and strict `agent:sidekick:<owner>:<job>` author formatting.
- `packages/sim/src/sidekick-build/modify.ts`: deterministic blueprint transforms (`taller`,
  `shorter`, `wider`, `rotate`, `swap_material`, `remove_group`) plus whole-footprint preflight
  and private `RingBuildingLog` dry-run planner (enforcing owner checks and shared-world claims
  before any part is removed or placed).
- `packages/sim/src/sidekick-build/undo.ts`: seam-wrapped drone flight stepping, blueprint cloning,
  and authenticated job-scoped rollback (`rollbackWorldBuildingByAuthor` on
  `agent:sidekick:<owner>:<job>` with exact `BuildInstance` restoration).
- `packages/sim/src/sidekick-build/behaviours.ts`: `SidekickBuildQueue` (one active job at a time,
  fly-over travel to site, whole-footprint site check before any mutation, bottom-up placement
  capped at `<= 8` parts/tick, shared-world token-bucket rate limiting, owner `taskId` enforcement,
  `stop` keeping placed parts, phase transitions `waiting` -> `checking` -> `building` ->
  `done` / `partial` / `failed` / `stopped`).
- `packages/sim/src/sidekick-build/session.ts` and `index.ts`: `World`-scoped session bindings
  and live build instance map compatible with `BuildSelection.resolve` (`#7191`).
- `packages/sim/src/sidekick-build/sidekick-build.test.ts`: 14 unit and budget tests.

## Verification & Measurements

- Focused unit suite (`packages/sim/src/sidekick-build/sidekick-build.test.ts`): **14 passed**
  (covers whole-footprint refusal before any part, protected zones/reach/flags, seam-wrapped
  drone fly-over, bottom-up `<= 8` parts/tick pacing, `agent:sidekick:<owner>:<job>` authorship,
  stop keeping parts, undo-by-job isolation including active-job and modify-job undo, all 6
  `modify` ops, queue sequencing and cap, mid-build obstruction `partial` handling, and
  shared-world missing-`taskId` refusal + agent rate-limit throttling).
- Building tick budget (`measureBudget`, 5 rounds, 2 warmups, 64-part 4x4x4 build at 8 parts/tick):
  **0.1023 ms/tick raw, 0.0958 ms/tick normalised** against the `0.2 ms/tick`
  `BUDGET_BUILDING_TICK_MS` target (well within budget).
- Full `pnpm check` run recorded on the PR comment once committed.

## Parallel Staging Note

This PR remains **draft** until upstream dependencies `#7187` (PR `#7210`) and `#7189`
(PR `#7214`) merge to `main`. Once both land, merge `origin/main`, delete `contract-mirror.ts`,
switch imports to `@arcward/core` and `../blueprints/index.ts`, re-run `pnpm check`, and mark
ready for review.

## 2026-12-21: mirror removed

Merged `main`: the contract (#7187, via #7347) and `packages/sim/src/blueprints` (#7189) are
both there. Deleted `sidekick-build/contract-mirror.ts`. Blueprint types, limits, job and step
messages and guards come from `@arcward/core`; `checkSite`, `validateBlueprint`,
`instantiateBlueprint` and `gridPosition` come from `../blueprints`. The real validator also
accepts each kind's catalogue materials (the mirror allowed only slot 0). All 14 sidekick-build
tests and the blueprint tests pass.

## 2026-12-21: fixes after independent review

- `swap_material` now changes the world: planned parts carry `mat`, and part matching treats
  material as identity, so changed parts are replaced (test now swaps to slot 2 and checks the
  live parts).
- Undoing a build after modifies rolls back every later modify of that instance first, newest
  first, then the build, so parts a `taller` added no longer stay floating (new test).
- In a shared world (`config.sharedWorld` or the shared flags) without a bound `canBuild`,
  builds are refused as `claimed`, matching modify (new test).
- Left as follow-ups (not blocking, flag-only): partial builds get no instance and partial
  modifies don't update the part list; `taskId` is checked for shape, not traced to owner
  input (design 77 §9.1); `#stateOutbox` is not drained yet; `#history` keeps full job copies
  including private blueprint tags.
- Re-review follow-up: undoing a build now also stops any running or queued modify of that
  instance and rolls back every accepted modify of it (running, stopped part-way, partial or
  done), newest first, using a per-instance list of modify authors. New test undoes a build in
  the middle of a 6-layer `taller` and checks nothing is left.
