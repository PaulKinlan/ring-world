---
id: perf-sidekick-build
title: "Measure frame time while building"
milestone: sidekick-build
wave: 60
package: apps/web
owns:
  - apps/web/src/sidekick/build-perf/**
depends_on: [sim-sidekick-build, web-layout-sandbox]
critical_path: false
size: S
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Building must not hitch the game (design 77 §10).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Bench: 512-part build in the sim tick, sandbox cold start and run, frame time during a streamed job; numbers in the log and perf dashboard.

## Steps

1. Fail if sim tick exceeds the building budget or frame time p95 rises over 1 ms.

## Definition of done

Numbers recorded; budgets met or issues filed.

## Out of scope

Optimising.
