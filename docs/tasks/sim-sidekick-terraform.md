---
id: sim-sidekick-terraform
title: "Terraform and dig_down behaviours with undo"
milestone: sidekick
wave: 20
package: packages/sim
owns:
  - packages/sim/src/sidekick-terraform/**
depends_on: [sim-sidekick-entity]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

Sidekicks act at once and everything is undoable (SK3): repeated dig brush ops over an area until it matches, and a shaft towards the foundation.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`terraform` and `dig_down` behaviours plugged into the sidekick queue; every op authored `agent:sidekick:<owner>:<n>` with task id; `sidekickUndo` rolls back by task using `rollbackByAuthor` in `digging/edit-log.ts`.

## Steps

1. Tests: flatten converges and stops; protected zones and reach refuse with a reason; undo restores the exact volume.
2. Batch ops like player digs; budget per tick in the log.

## Definition of done

Tests pass; undo is exact.

## Out of scope

Building parts (later task).
