---
id: web-blueprint-library
title: "Private blueprint library in the browser"
milestone: sidekick-build
wave: 59
package: apps/web
owns:
  - apps/web/src/sidekick/library/**
depends_on: [contract-sidekick-build]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Save what your sidekick built and place it again for free (design 77 §8, private first).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Library panel: save last job, list, search by your tags and part counts, place; storage key registered in the save registry.

## Steps

1. Register the new storage key (save registry rule).
2. No sharing UI; nothing leaves the browser in this task.

## Definition of done

Save and place from the library work behind the flag.

## Out of scope

Account sync.
