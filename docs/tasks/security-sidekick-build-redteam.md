---
id: security-sidekick-build-redteam
title: "Red-team tests for sidekick building"
milestone: sidekick-build
wave: 60
package: apps/web
owns:
  - apps/web/src/sidekick/redteam-build/**
depends_on: [sim-sidekick-build, web-layout-sandbox, capabilities-build-tools]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Prove other players cannot steer, read or abuse a building sidekick (design 77 §9).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Scripted hostile builds and tags near a site, script escape attempts, modify on someone else's build, a build with no owner task id on a shared world, rate-limit checks.

## Steps

1. Assert nothing from others reaches the context card and no unprompted build happens.
2. Add the suite to the weekly security audit playbook list in the log.

## Definition of done

Suite passes and is part of `pnpm check`.

## Out of scope

Fixing found issues beyond small ones (file issues).
