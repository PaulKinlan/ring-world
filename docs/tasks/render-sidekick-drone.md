---
id: render-sidekick-drone
title: "The sidekick drone and its working effects"
milestone: sidekick
wave: 19
package: packages/render
owns:
  - packages/render/src/sidekick/**
depends_on: [contract-sidekick-messages]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

Draw the small flying survey drone (SK4): Arcward's own look, through the model pipeline, with landing, digging and agent-badge effects (37).

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Instanced drone pass fed by `sidekickState`; dig sparks or dust while terraforming; the agent badge from 37.

## Steps

1. Concept sketch and silhouette in the PR for Paul.
2. Budget per quality tier in the log.
3. Needs a real GPU check (label `needs-gpu-check` until done).

## Definition of done

Drone visible behind `?flags=sidekick` on the preview; budgets met.

## Out of scope

Sidekick logic.
