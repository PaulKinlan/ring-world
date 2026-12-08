# 2026-12-08 worldgen-tree-shapes (issue #82)

Tool: Antigravity (`[antigravity hydrogen-l-tf-xhigh]`). Branch `antigravity/worldgen-tree-shapes-82` (from `origin/main` `ee79020`).

## Goal

Implement procedural tree mesh generation (`growTree`), worker job handler (`life/shapes/job.ts` for `genTreeMesh`), golden fingerprints (`golden/1-dev/tree-shapes.json`), tests, and interactive orbit workbench (`packages/worldgen/workbench/tree.html`) per `docs/tasks/worldgen-tree-shapes.md`.

## Progress

- Claimed `#82` and read `docs/tasks/worldgen-tree-shapes.md`, `docs/tasks/contract-plants.md`, `docs/design/12-living-world.md`, and `packages/content/src/life/plant-species/*.json`.
- Implementing tests, procedural tree generator, job handler, and workbench using temporary local mirrors matching `contract-plants.md` until `#80` merges to `main`, then switching to `@arcward/core` imports.
