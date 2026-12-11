---
id: sim-migration-journey
title: "Join a journey and record the stages you were there for"
milestone: ideas
wave: 28
package: packages/sim
owns:
  - packages/sim/src/journeys/**
depends_on: [worldgen-migration-journeys]
critical_path: false
size: S
design: [58-follow-the-migration.md]
---

## Goal

The sim tracks the journey the player has joined and writes a journal chapter for each stage they were present at.

Idea G8 (Follow the migration). Flag-only (`?flags=follow-migration`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`Journey`, `herdAt`; the journal entry API.

## Produces

- `joinJourney(id)`, `leaveJourney()`, `journeyState()`; `stageWitnessed` events and journal chapters.

## Steps

1. Tests first: present inside the window and radius counts once; absent does not; state survives reload.
2. Build.

## Definition of done

Tests pass.

## Out of scope

Interface.
