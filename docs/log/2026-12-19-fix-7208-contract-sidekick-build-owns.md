# Fix `contract-sidekick-build` ownership scope (#7208)

## What changed

Updated `docs/tasks/contract-sidekick-build.md` so its `owns` list and steps explicitly
authorize the three shared `@arcward/core` wiring files required to fulfill the task's
stated deliverables (`#7187`, draft PR `#7210`):

- `packages/core/src/index.ts` (additive re-export of `sidekick-build` only)
- `packages/core/src/messages.ts` (additive registration of `sidekickBuildJob` and
  `sidekickJobStop` in `MainToSim`, `sidekickJobState` in `SimToMain`, and all three in
  `MESSAGE_TYPES`)
- `packages/core/src/messages.test.ts` (unit tests for worker message recognition and
  union narrowing)

## Why

`docs/tasks/contract-sidekick-build.md` required exporting the new types from
`@arcward/core` and registering three additive worker messages, but its `owns` list
previously covered only `packages/core/src/sidekick-build/**`. Because `index.ts` and
`messages.ts` (`MainToSim`, `SimToMain`, and `MESSAGE_TYPES`) are explicit rather than
auto-discovered, PR `#7210` could not finish wiring `#7187` without violating task
ownership. Expanding `owns` aligns `contract-sidekick-build` with the rest of the
`contract-*` specs (`contract-craft.md`, `contract-explore.md`, `contract-spin-gravity.md`).

No runtime or package code changed in this PR; `#7187` (PR `#7210`) can now complete the
additive barrel export, worker union registration, and tests in one clean `contract` PR.

## Verification

- Verified `pnpm tasks` parses the updated frontmatter cleanly and keeps
  `contract-sidekick-build` unblocked in wave 57.
- Ran `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on the latest commit.
- Docs-only spec change: no preview UI or GPU work required.
