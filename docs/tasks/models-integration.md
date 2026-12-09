---
id: models-integration
title: "Models in the game: ruins in the world and craft models, behind ?flags=models"
milestone: M2
wave: 17
package: apps/web
owns:
  - apps/web/src/models/**
  - apps/web/src/flags/models.ts
  - apps/web/src/flags/models.browser.test.ts
  - demos/models/**
depends_on: [render-model-reader, render-model-pass, render-model-weathering, worldgen-model-sites, assets-models-publish]
critical_path: false
size: M
design: [05-architecture.md, 14-threads-and-workers.md, 24-streaming-and-lod.md]
---

## Goal

Walk up to a ruin. With `?flags=models`, sites from worldgen become instances the renderer draws, and with `craft` the flycycle and ship use their models.

## Consumes

`modelSitesFor`, the model store and pass, the manifest, `render-craft`'s placeholder hook.

## Produces

- Wiring that asks for sites near the camera, turns them into packed instances each frame (camera-relative), and hands them to the render worker.
- A note and small PR to `render-craft` swapping its placeholder for the craft models when both flags are on.
- `demos/models/README.md` with links that start next to a ruin on three rings.

## Steps

1. Browser test: with the flag, a known ruin site draws; without it, nothing changes.
2. Wire, then write the demo.

## Definition of done

- Frame time unchanged with the flag off. With it on, `gpu.models` and `modelSitesMs` reported in the perf HUD.
- Checked on a Cloudflare preview link; screenshots in the PR.

## Out of scope

Collision with models, entering buildings, on by default (Paul decides after seeing it).
