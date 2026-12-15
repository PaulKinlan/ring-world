---
id: deps-savings-inventory
title: "Measure removable dependency chains and rank real install savings"
milestone: M4
wave: 51
package: tools/check
owns:
  - tools/check/src/dependency-inventory*
depends_on: []
critical_path: false
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md]
---

## Goal

Find the next genuine reduction after removal of workers-types. Dropping the direct @vitest/browser declaration still installs it via @vitest/browser-playwright. A smaller declaration count alone is misleading.

## Consumes

Read Rule 12, pnpm-workspace.yaml, pnpm-lock.yaml, tools/check/src/workspace.ts, yaml-lite.ts, #6482 and #5347. At audit time 30 projects declared no external runtime tools and ten direct development tools at the root.

## Produces

A zero-dependency, read-only inventory command and tested report listing root owners, shared versus exclusive transitives, pinned versions, host and estimated removable bytes. Publish the top three candidate decisions in the log.

## Steps

1. Start with fixtures for a diamond dependency, aliases, optional platform binaries and two peer variants. Use the pinned pnpm CLI JSON or existing parsing helpers. Traverse from each root separately and flag unresolved edges. Never scan unrelated worktrees or count fixtures as packages.
2. Separate portable lock graph counts from host-specific disk measurements. Count a shared file once, state treatment of hardlinks and symlinks, and distinguish logical bytes from reclaimable host storage. Report any registry dependency bundled inside a binary separately.
3. Confirm one candidate in an isolated disposable install. Compare before/after package identities, disk, cold build, checks and browser coverage. Include the negative @vitest/browser example. Link existing security fixes to #5347.

## Definition of done

- [ ] Run with no network against the installed checkout. Stable machine-readable output, no workspace mutations, actionable errors if installation is missing. A shared transitive cannot be counted as removed while another owner remains.
- [ ] Classify keep/remove/investigate with numbers and a rollback path. For actual removal, open a dedicated dependencies PR only after proving coverage. No new runtime packages.
- [ ] Tooling only. No skeleton flag or GPU pass. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

This is evidence gathering under Design 73 §6. No test runner migration, Playwright deletion, registry age waiver or lockfile edits.
