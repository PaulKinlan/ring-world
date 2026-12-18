---
id: web-sidekick-refine
title: "Look at the build and fix it"
milestone: sidekick-build
wave: 60
package: apps/web
owns:
  - apps/web/src/sidekick/refine/**
depends_on: [render-build-check-capture, web-sidekick-stream-apply]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Builds that look off get fixed in at most 2 passes (design 77 §7).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

After a solo build job: capture, ask the brain for modify steps, apply, repeat at most twice; card shows checking and fixes.

## Steps

1. Never on shared worlds.
2. Tools allowed in a refine pass are the job's own, fixed before the picture is read.

## Definition of done

Refine runs on a solo job behind the flag.

## Out of scope

Captures.
