---
id: deps-test-parity-study
title: "Benchmark native Node test feasibility and map browser migration blockers"
milestone: M4
wave: 52
package: tools/check
owns:
  - tools/check/bench/dependency-parity/**
depends_on: [deps-savings-inventory]
critical_path: false
size: M
design: [73-lean-zero-dep-build-and-worktree-architecture.md]
---

## Goal

Resolve the open evidence questions in Design 73 §6 before deciding on replacing any test tooling. The audit found 459 files ending in .browser.test.ts, 105 mentioning vitest/browser and 23 of 29 GPU scripts mentioning Playwright. Recalculate on the tested commit.

## Consumes

Use the inventory report, packages/testkit/src/browser.ts, provider.ts, tools/bench/gpu-checks, tools/trace and existing browser configurations. Read #6417 and #6457 for known reliability problems.

## Produces

A disposable, opt-in benchmark and decision record in the session log. Keep normal test scripts unchanged. Report feasibility separately for Node, browser automation and browser provisioning.

## Steps

1. Select a deterministic math case, a timers/mocks case and an import-transform case. Run the same assertions through current Vitest and a temporary node:test equivalent. Confirm both surface an intentional failure and exit nonzero. Report unsupported transforms and skipped coverage.
2. Inventory locator waits, permissions, tracing, screenshots, WebGPU adapters, isolation headers, worker lifetimes and browser installation on Linux and Apple Silicon. Distinguish text matches from exercised behaviour. Do not implement a new browser runner.
3. Alternate matched cold and warm runs with identical concurrency and versions. Publish repetitions, median, p95 where meaningful, peak RSS, installed bytes and full-check extrapolation assumptions. Identify which dependencies would actually become unreachable.

## Definition of done

- [ ] Include exact reproduction commands and per-case pass, failure and skip counts. No dependency edits or replacement of the normal test gate. Report missing hardware measurements as outstanding.
- [ ] Make an explicit recommendation per tool with a rollback plan. Obtain the project owner’s decision before creating migration tasks or changing default runners.
- [ ] Tooling only. No skeleton flag or GPU pass. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No CDP client, browser downloader, mass test rewrite or removal of existing validation.
