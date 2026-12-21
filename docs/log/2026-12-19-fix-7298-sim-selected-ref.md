# Sidekick sim `@selected` dispatch and worker integration (#7298)

Staged `#7298` strictly inside `packages/sim/src/sidekick-refs/resolver.ts`, `packages/sim/src/sidekick-worker.ts`, and their tests.

## Upstream dependency status

- Core contract PR `#7297` (`ResolvedSidekickRef.selected` and `'@selected'` in `SidekickRef`) is merged on `main`.
- Upstream PR `#7213` (`packages/sim/src/sidekick-refs/selected.ts` for `#7191`) is still open as a draft PR (waiting on `#7187` / PR `#7210`).
- Per `AGENTS.md` parallel staging rules, `resolver.ts` includes a temporary isolated local `BuildSelection` mirror matching `#7213`'s exact `select(world, id)` / `resolve(world, builds, visibleM)` contract, and this PR is kept **draft** until `#7213` merges so the mirror can be swapped cleanly to `import { BuildSelection } from './selected.ts'`.

## What changed

- `packages/sim/src/sidekick-refs/resolver.ts`:
  - Added `@selected` dispatch in `createRefResolver.handle` behind `sidekick-build`, sharing a single memoized `surveyViewWithHit` pass with `@target` to supply unobstructed `visibleM`.
  - Supplied live parts from the world's `RingBuildingLog` (projecting only numeric geometry fields, never author strings) when `buildingEnabled(world)` is true, plus injectable `selection` and `builds` options.
  - Projected build centre into `pos` and explicitly constructed `selected: { bounds: { sizeS, sizeU, heightM }, partCount }`, never spreading the selection binding and never emitting `instanceId` or extra properties.
- `packages/sim/src/sidekick-worker.ts`:
  - Added session-scoped `selectBuild(world, instanceId)` gated on active trusted session, ring, `sidekick`, and `sidekick-build` (no edit authority).
  - Cleared stale build selection on ring change, session switch/revocation, and bridge disposal.
- `packages/sim/src/sidekick-refs/resolver.test.ts`, `packages/sim/src/sidekick-refs/redteam.test.ts`, and `packages/sim/src/sidekick/worker-wiring.test.ts`:
  - Added tests covering explicit selection, reticle fallback, removal/stale clearing, misses, flag-off suppression, hostile extra field/`instanceId`/author stripping, cross-owner/ring isolation, worker round-trips, and zero building-log mutation.

## Verification

- Targeted tests: `packages/sim/src/sidekick-refs/resolver.test.ts`, `packages/sim/src/sidekick-refs/redteam.test.ts`, `packages/sim/src/sidekick/worker-wiring.test.ts`
- Full workspace check: `CI=true pnpm check`

## 2026-12-21: mirror removed

Merged `main` and #7213. `resolver.ts` now uses `BuildSelection` from `./selected.ts`; the
local copy of its reticle and binding code is deleted. The resolver still projects only the
core `selected` fields (centre, bounds, part count) into the reply, never `instanceId`.

## 2026-12-21: fixes after independent review

Merged #7331. `@selected` now resolves whole tracked sidekick build instances
(`getSidekickBuildInstances`), keyed by the instance id `build.modify` takes, instead of
treating every building part as its own build. `selectBuild(world, partId)` maps the part the
owner selected to the instance that contains it (or clears). The worker test now builds a
two-storey tower through the sidekick build queue and checks `partCount: 2` and the full
height; a loose player part is never named. Dispatch unit tests pass an explicit
one-part-per-build provider.
