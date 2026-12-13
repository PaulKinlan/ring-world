# @arcward/tool-check

Repository checks: package layers, import boundaries, determinism bans, task-file lint, the task board.

- **Layer:** 8. May depend only on packages of a lower layer: none.
- **Tasks:** `repo-scaffold` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test tool-check
```

or, from this folder, `pnpm vitest run`.

## Check slots (cross-worktree)

The Node/build phase of `pnpm check` takes one of `2` cross-worktree slots (`src/check-slots.ts`,
d59090cc6 #5393; CI uses `1`). It waits up to `10` min for a free slot and holds a `15` min
lease, so a re-run can block even when Turbo's cache would make it fast. Overrides:
`ARCWARD_CHECK_SLOTS`, `ARCWARD_CHECK_CONCURRENCY`, `ARCWARD_CHECK_SLOT_DIR`.

Separately, `src/render-slot.ts` coordinates package work across checks sharing
`ARCWARD_CHECK_SLOT_DIR`, even when the Node slot limit is off. Render browser tests
wait for admitted Node/build and browser work to finish, then run with one Chromium
worker. Each gate or peer acquisition waits up to `30` min; a dead PID or a lease
older than `60` min can be reclaimed. Standalone Vitest runs do not use this gate.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
