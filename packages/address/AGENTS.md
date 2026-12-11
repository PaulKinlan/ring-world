# @arcward/address

World URLs: parse, format, normalise ring names, encode sectors as pronounceable words.

- **Layer:** 2. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/rng`.
- **Tasks:** `address` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test address
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
