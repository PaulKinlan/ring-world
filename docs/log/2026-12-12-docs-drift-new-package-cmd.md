# Docs drift pass: capabilities-registry scaffolder command — 2026-12-12

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `6bce756e..43872689`
(one merged PR: #5310, the `packages/capabilities` scaffold for #4865).

## What I did

- Compared #5310 against the docs that describe its area: `docs/tasks/capabilities-registry.md`,
  `docs/design/39-ai-sidekicks.md`, `docs/design/README.md`, the root `README.md`,
  `docs/README.md`, and the M1 plan's package/layer sections.
- Found one plainly factual drift: step 1 of `docs/tasks/capabilities-registry.md` named
  `pnpm new-package capabilities`, a script that does not exist (root `package.json` defines
  `new:package`, and the CLI requires `--layer N`). Reproduced:
  `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "new-package" not found`. Wrong since the task
  file was added in `40dbd13e` (PR #4850); #5310's own log used the correct
  `pnpm new:package ... --layer 4`. Filed #5317 and fixed the command to
  `pnpm new:package capabilities --layer 4` — command fix only, no task-scope change.

## What I checked and left alone

- The M1 plan's layer table omits `capabilities` (and `perfkit`): it is the historical
  2026-12-08 M1 plan, not a live registry ("No central table"; layers are enforced
  per-package by the checker). Not drift.
- Design 39's status "draft for Paul to edit ... nothing here is built yet" stays: #5310 is
  an empty scaffold (`export {}`), the registry itself is not built, and the status line is
  Paul's editorial marker on a draft.
- The new package's `AGENTS.md` test command (`pnpm test capabilities`) matches the root
  `test` script convention used by every other package. No drift.

## Left unfinished

Nothing for this finding. The registry implementation, tests and search-budget measurements
remain with task #4865 (cap-reg's follow-up PRs).
