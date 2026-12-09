---
id: assets-models-publish
title: "Publish the first models into assets/models"
milestone: M2
wave: 16
package: assets/models
owns:
  - assets/models/*/**
  - assets/models/manifest.json
depends_on: [tools-model-import-cli, assets-model-flycycle, assets-model-personal-ship, assets-model-ruin-kit]
critical_path: false
size: S
design: [33-visual-target.md]
---

## Goal

Run the generators through the import gate and commit the runtime files, so the game has real models to load.

## Consumes

`pnpm models import`, the three generator tasks.

## Produces

- `assets/models/flycycle/`, `personal-ship/`, and four ruin pieces for two seeds each, with `SOURCE.md` and all three levels of detail.
- Updated `manifest.json`.

## Steps

1. Run the imports.
2. `pnpm models check`.

## Definition of done

- `pnpm check` passes; total under 4 MiB.

## Out of scope

Changing generators or tools.
