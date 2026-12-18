---
id: web-sidekick-jobs
title: "Job cards with stop and undo in the sidekick panel"
milestone: sidekick-build
wave: 58
package: apps/web
owns:
  - apps/web/src/sidekick/jobs/**
depends_on: [contract-sidekick-build]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

Every request becomes a visible job you can stop or undo while you keep playing (design 77 §1).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

Job card list (phases waiting, thinking, building, checking, done, partial, failed, stopped), at most 6, fade on done, stop button, undo by job id, part count.

## Steps

1. House UI style (design 67); plain DOM, no per-frame work.
2. Cards show only the owner's own words.
3. Browser test: queue two jobs, stop one, undo the other.

## Definition of done

Cards appear for sidekick jobs behind the flag.

## Out of scope

Streaming (separate task).
