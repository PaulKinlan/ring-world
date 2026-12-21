---
id: web-sidekick-build-integration
title: "Wire sidekick building together behind a flag"
milestone: sidekick-build
wave: 60
package: apps/web
owns:
  - apps/web/src/sidekick/build-integration/**
  - apps/web/src/flags/sidekick-build.ts
depends_on: [sim-sidekick-build, capabilities-build-tools, sim-ref-selected, web-sidekick-jobs, web-sidekick-stream-apply, web-layout-sandbox, web-sidekick-refine, web-blueprint-library, content-building-parts-expansion]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Turn the pieces into one experience behind `?flags=sidekick-build`.

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Integration wiring in `apps/web/src/flags/sidekick-build.ts` (pre-registered as an experimental opt-in flag by `#7249`), select key for `@selected`, brain wiring (on-device, plus hosted if WC2 = b), library and jobs in the panel, a try-it link in the log.

## Steps

1. Browser test: ask for a tower, see parts go up, stop, undo, save, place from library.
2. Screenshots in the log.

## Definition of done

Paul can try it with one link.

## Out of scope

Default on.
