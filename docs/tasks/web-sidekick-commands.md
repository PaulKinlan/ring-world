---
id: web-sidekick-commands
title: "No-model commands, recall hotkey and whistle button"
milestone: sidekick
wave: 19
package: apps/web
owns:
  - apps/web/src/sidekick/commands/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

A useful sidekick on every device, and recall that never waits for a model (39 sections 3 and 5).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Small grammar for follow, stay, come back, stop, flatten here, dig down, undo that; recall hotkey (check `keyboard-guards`) and a whistle button.

## Steps

1. Tests for each phrase and for misfires.
2. Recall sends `sidekickRecall` immediately.

## Definition of done

Commands work with no model present.

## Out of scope

Free-form language.
