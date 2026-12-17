---
id: sim-sidekick-build
title: "The build behaviour: fly over and place parts"
milestone: sidekick-build
wave: 59
package: packages/sim
owns:
  - packages/sim/src/sidekick-build/**
depends_on: [sim-blueprint-validate]
critical_path: false
size: M
design: [77-sidekick-building.md, 39-ai-sidekicks.md]
---

## Goal

The drone builds a blueprint part by part where you asked (design 77 §3).

All of it stays behind `?flags=sidekick-build` (which needs `sidekick`) and must not displace current milestone work.

## Produces

`build(blueprint, at)` and `modify(instance, step)` behaviours in the sidekick queue; site check first; at most 8 parts per tick bottom up; ops authored `agent:sidekick:<owner>:<job>`; undo by job; phases reported.

## Steps

1. Tests: whole footprint refused before any part; stop keeps parts; undo restores exactly.
2. Shared worlds: refuse a job without an owner task id; respect agent rate limits.
3. Within the building tick budget.

## Definition of done

A blueprint builds and undoes in the sim behind the flag.

## Out of scope

Brains.
