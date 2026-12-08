# @arcward/ui

HTML overlay on the main thread: preset picker, time, share, performance HUD, errors, survey readout.

- **Layer:** 6. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/address`, `@arcward/obs`.
- **Tasks:** `ui-overlay`, `survey-pointer` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test ui
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
