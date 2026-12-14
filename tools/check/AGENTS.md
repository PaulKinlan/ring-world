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
`src/check-budget.ts`, d59090cc6 #5393; CI and low-memory `<= 10 GiB` hosts default to `1` slot,
DAG concurrency `1`, and `ARCWARD_NODE_WORKERS=1` to avoid swap thrashing, #5752). It waits up to
`25` min (`ARCWARD_CHECK_WAIT_MS`) with `30` s periodic queue diagnostics showing active slot PIDs
and elapsed durations, and holds a `30` min live-PID lease (#5733). Overrides:
`ARCWARD_CHECK_SLOTS`, `ARCWARD_CHECK_CONCURRENCY`, `ARCWARD_CHECK_WAIT_MS`,
`ARCWARD_CHECK_SLOT_DIR`, `ARCWARD_NODE_WORKERS`.

Separately, `src/render-slot.ts` coordinates package work across checks sharing
`ARCWARD_CHECK_SLOT_DIR`, even when the Node slot limit is off. Render browser tests
wait for admitted Node/build and browser work to finish, then run with one Chromium
worker. Each gate or peer acquisition waits up to `30` min; a dead PID or a lease
older than `60` min can be reclaimed. Standalone Vitest runs do not use this gate.

`src/gvs-install.ts` (`#5724`, `#6206`) adds a cross-worktree reader-writer gate for pnpm's
shared Global Virtual Store (`<storeDir>/links`) using the same lock directory.
`run-check.ts`, standalone `dag/runner.ts` runs (`pnpm test*`, `pnpm build`, `pnpm golden:update`),
`node tools/check/src/gvs-install.ts --read -- <cmd...>`, and `@arcward/testkit`'s
`resilientPlaywright` browser provider register concurrent `gvs-reader-*` markers;
`node tools/check/src/gvs-install.ts` drains active readers before running a shared GVS
install, or bypasses `<storeDir>/links` with `--config.enable-global-virtual-store=false`
in isolated mode (`--isolated`, `CI=true`, `ARCWARD_INSTALL_ISOLATED=1`, or `os.tmpdir()`).
Overrides: `ARCWARD_GVS_LOCK`, `ARCWARD_INSTALL_ISOLATED`. See `docs/ops/worktree-install.md`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
