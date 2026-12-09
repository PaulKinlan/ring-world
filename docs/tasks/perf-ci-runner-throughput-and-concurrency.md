---
id: perf-ci-runner-throughput-and-concurrency
title: "CI Runner Throughput, Main Concurrency Cancel-in-Progress, Flag Auto-Discovery & #2047 Test Speedups"
milestone: M1
wave: 26
package: .github/workflows
owns:
  - .github/workflows/main.yml
  - apps/web/src/flag-hub/catalog.ts
  - apps/web/src/flag-hub/catalog.test.ts
depends_on:
  - deploy-pipeline
  - ui-flag-hub
critical_path: false
size: S
design:
  - 08-performance-and-observability.md
  - 09-parallel-development.md
---

## Goal

Eliminate CI queue starvation, flaky pointer-lock / worker-boot overhead, and manual flag-registry merge collisions observed during high-velocity multi-agent swarms (`90+` PRs/hr):
1. **Cancel superseded `Main` runs (`.github/workflows/main.yml`):** `.github/workflows/pr.yml` sets `concurrency: { group: pr-${{ github.event.pull_request.number }}, cancel-in-progress: true }`, and `.github/workflows/main-red.yml` already ignores stale commits (`if [ "$head" != "$SHA" ]`), yet `.github/workflows/main.yml` currently omits any `concurrency:` block. Under rapid squash merges, queued `Main` jobs stack up and starve shared GitHub runner minutes needed by `PR checks`.
2. **Auto-discover `flag-hub` metadata (`apps/web/src/flag-hub/`):** `catalog.test.ts:177-180` currently requires a manual `WEB_FLAG_HUB_ENTRIES` row for every file matched by `allFlags()`, causing isolated new `apps/web/src/flags/*.ts` PRs to fail `@arcward/web` Node Vitest unless they edit shared `flag-hub` files (violating parallel file isolation).
3. **Lock in `#2047` CI test speedups & prevent timer regressions:** preserve the root fixes discovered during `#2047` across Node and Chromium suites (`ba-bil` sector avoids spurious bare-ring `start-view` worker boots; `5 ms` event-driven `vi.waitFor` polls replace fixed `setTimeout` sleeps; pointer-lock `until` re-dispatches `PointerEvent`s for `#2246` flake immunity).

## Consumes

- `.github/workflows/main.yml`, `.github/workflows/pr.yml`, `.github/workflows/main-red.yml`.
- Measured `#2047` before/after timings in `docs/log/2026-12-09-perf-2047-web-flags-browser-tests.md`, `docs/log/2026-12-09-perf-2047-web-flags-browser-tests-batch2.md`, and `docs/log/2026-12-09-perf-2047-web-nonflag-browser-tests.md`:
  - Batch 1 (`apps/web/src/flags/*.browser.test.ts` avoiding bare-ring `start-view` worker + tight `vi.waitFor`): `ui-onboarding-and-privacy` `7,768 -> 1,026 ms` (`-86.8%`), `audio-soundscape` `2,398 -> 42 ms` (`-98.2%`), `craft` `2,175 -> 350 ms` (`-83.9%`), `ui-adaptive-scrim` `1,944 -> 557 ms` (`-71.3%`), `models` `1,856 -> 117 ms` (`-93.7%`), `worldgen-notable-features` `1,290 -> 5 ms` (`-99.6%`); all `21` non-GPU flag files in `4.67s`.
  - Batch 2 (`15` remaining non-GPU flag files): `3.77s -> 2.89s` (`physical-artifacts` `441 -> 242 ms`, `field-journal` `111 -> 49 ms`, `world-markings` `88 -> 40 ms`, `survival` `65 -> 23 ms`).
  - Batch 3 (`15` non-flag/non-`building` Chromium files + `#2246` pointer-lock fix): `mobile/integration` `5,638 -> 4,070 ms` (`-27.8%`), `bench` `1,878 -> 1,402 ms` (`-25.3%`), `atlas-store` `486 -> 151 ms` (`-68.9%`), `postcard` `186 -> 123 ms` (`-33.9%`), `quick-jump` `106 -> 85 ms` (`-19.8%`); `15/15` files (`97/97` tests) in `31.54s` under `CI=1`.
  - Node `measureBudget` & loop-tuning savings (`#2315`, `c5306424`): `-45.1%` across `12` `@arcward/render` and `@arcward/worldgen` Node test suites with `0` weakened assertions.

## Produces

- `.github/workflows/main.yml`: explicit `concurrency: { group: main-ci, cancel-in-progress: true }` (note: `.github/workflows/` changes are separated into their own tiny workflow PR and coordinated with Paul/workflow rules).
- `apps/web/src/flag-hub/catalog.ts` & `catalog.test.ts`: auto-derived metadata fallback for `allFlags()` modules that define self-contained descriptions/categories, eliminating cross-PR `WEB_FLAG_HUB_ENTRIES` conflicts.

## Steps

1. Land `flag-hub` auto-discovery in its own small `apps/web/src/flag-hub/` PR so independent `?flags=<name>` PRs require zero shared-file edits.
2. Open a small standalone workflow PR adding `concurrency: { group: main-ci, cancel-in-progress: true }` to `.github/workflows/main.yml` and confirm `main-red.yml` tracks latest `main` SHA cleanly when intermediate `Main` runs cancel.
3. Keep `instant-class-switch.browser.test.ts` (2 remaining bare `/r/amber-hollow` boots + 12 default `vi.waitFor` polls) as a clean GPU-locked `#2047` follow-up item.

## Definition of done

- Isolated `apps/web/src/flags/<name>.ts` PRs pass `@arcward/web` Node Vitest without modifying `apps/web/src/flag-hub/*`.
- Rapid merges onto `main` cancel superseded `Main` workflow runs instead of queuing stale runner backlogs.
- Zero regression in `PR checks` duration, zero pointer-lock flake reoccurrences (`#2246`), and passing `biome check`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build`.

## Needs a real GPU

- Verify the optional `instant-class-switch.browser.test.ts` follow-up under Mac `[gpu-lock]` (none required for the `.github/workflows/main.yml` or `flag-hub` slices).

## Out of scope

- Removing or weakening any assertion, coverage, or WebGPU check in `pr.yml`, `main.yml`, or `nightly.yml`.
