---
id: web-sidekick-hud
title: "Sidekick panel"
milestone: sidekick
wave: 19
package: apps/web
owns:
  - apps/web/src/sidekick/hud/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

Show the sidekick's state, current job, and undo (SK3), consistent with the playtest layout work.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Panel showing status, queue, last reply, Undo and Recall buttons, and the 'Keep working while I'm gone' switch (SK5).

## Steps

1. Follow `docs/design/30-accessibility.md` and the layout rules from the playtest fixes.
2. Screenshots in the PR.

## Definition of done

Panel usable by keyboard and touch.

## Out of scope

Wiring to the sim (integration task).
