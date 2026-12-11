---
id: sim-ref-resolver
title: "Bound references and place memory"
milestone: sidekick
wave: 19
package: packages/sim
owns:
  - packages/sim/src/sidekick-refs/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

The sim does the geometry so the model works with names (39 section 4 layer 1): turn `@target`, `@player`, `@place:camp`, `feature:<id>` into positions and areas, and keep each sidekick's place memory.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`resolveRefs` handler returning `refsResolved` with typed fields only (position, radius, surface code, slope, feature kind); place memory API (name, list, forget).

## Steps

1. Tests: reticle hit gives `@target` with default radius; 'that hill' picks the nearest landmark in view direction; names are owner-local.
2. No free text from other players ever enters a resolved ref (39 section 9 rule 1).

## Definition of done

Tests pass; resolver output fits in about 150 tokens when printed.

## Out of scope

The context card text itself (`web-sidekick-context-card`).
