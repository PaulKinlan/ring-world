# @arcward/core

Contracts only: shared types, constants, message and shared-buffer layouts. No algorithms, no dependencies.

- **Layer:** 0. May depend only on packages of a lower layer: none.
- **Tasks:** `core-contracts` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test core
```

or, from this folder, `pnpm vitest run`.

Vitest runs Node tests in a fork pool with up to 3 workers locally or 2 in CI
(`bbc66f09e`). Set `ARCWARD_NODE_WORKERS` to a positive integer to override the
default. Both defaults and overrides are capped at `availableParallelism()`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

## What is here

One file per concept, all re-exported from `src/index.ts`:
`ids.ts`, `ring-spec.ts`, `coords.ts` (tiles, `deltaS`, `deltaPosS`), `worldgen.ts`
(`TileData`, `OverviewData`, `CoarseSample`, `Ground`), `light.ts`, `address.ts`, `obs.ts`,
`render-pass.ts`, `frame-uniforms.ts` (WGSL text plus offsets), `messages.ts`,
`layouts/` (seqlock, input and view snapshots), `flags.ts`, `budgets.ts`, `worker-scope.ts`.

## Proposing a contract change

1. Open a small PR that changes only this package (and its tests), labelled `contract`.
2. Say which tasks it affects. One contract PR at a time.
3. Work that depends on it starts after it merges.
