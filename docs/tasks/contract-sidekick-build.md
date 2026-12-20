---
id: contract-sidekick-build
title: "Additive core types for blueprints and build jobs"
milestone: sidekick-build
wave: 57
package: packages/core
owns:
  - packages/core/src/sidekick-build/**
  - packages/core/src/index.ts        # additive re-export of sidekick-build only
  - packages/core/src/messages.ts     # additive: sidekickBuildJob, sidekickJobState, sidekickJobStop
  - packages/core/src/messages.test.ts
depends_on: []
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

One shared shape for blueprints, build jobs and their messages so every other task can start.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`Blueprint` (v1, parts on the 2 m grid, caps), `BuildJob` and its phases, `BuildStep` (place, modify, layout_script, save), additive worker messages `sidekickBuildJob`, `sidekickJobState`, `sidekickJobStop`; exported from `@arcward/core` (`packages/core/src/index.ts`) and registered in `MainToSim`, `SimToMain`, and `MESSAGE_TYPES` (`packages/core/src/messages.ts`).

## Steps

1. Additive only: define new types and guards under `packages/core/src/sidekick-build/**`, re-export them from `packages/core/src/index.ts`, and register `sidekickBuildJob` and `sidekickJobStop` in `MainToSim`, `sidekickJobState` in `SimToMain`, and all three in `MESSAGE_TYPES` in `packages/core/src/messages.ts` (label the PR `contract`).
2. Unit tests for the type guards, the caps constants (512 parts, 64 by 64 m, 32 m high), and worker message recognition in `packages/core/src/messages.test.ts`.
3. Doc comments point to design 77 §1 to §3.

## Definition of done

Merged contract; other wave 58 tasks import it.

## Out of scope

Any behaviour.
