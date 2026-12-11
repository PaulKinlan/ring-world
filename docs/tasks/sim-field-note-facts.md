---
id: sim-field-note-facts
title: "What is in view: the facts for a photo"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/field-notes/**
depends_on: []
critical_path: false
size: S
design: [49-field-notes-from-a-photo.md]
---

## Goal

For a camera pose and time, return a small, typed bundle of true facts about what the photo shows.

Idea W9 (Field notes from a photo). Flag-only (`?flags=field-notes`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Survey results (`packages/sim/src/survey`), notable features (`featuresNear`), plant and animal lineages near a point, weather and season where those are available, the light functions. Use public functions as merged; a missing or flagged-off source contributes nothing.

## Produces

- `fieldNoteFacts(ctx, pose, fovDeg, timeS): FieldNoteFacts` with province, terrain, up to three features in the frame with bearing and distance, up to four lineages, weather, season, star and eclipse state. Only generated names; no player text.
- Deterministic, under 2 ms.

## Steps

1. Tests first: a feature behind the camera is not listed; the same inputs give the same bundle; no field can hold player-written text (type-level and a runtime check).
2. Build; benchmark.

## Definition of done

Tests and budget pass; bundles for the seven reference views are in the log.

## Out of scope

Writing sentences.
