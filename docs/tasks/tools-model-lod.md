---
id: tools-model-lod
title: "Model tool: build smaller levels of detail from a mesh"
milestone: M2
wave: 14
package: tools/models
owns:
  - tools/models/src/lod/**
depends_on: [contract-models]
critical_path: false
size: S
design: [04-rendering.md, 34-rendering-pipeline.md, 08-performance-and-observability.md, 24-streaming-and-lod.md]
---

## Goal

Given a `SourceMesh`, return simpler versions of it that keep the silhouette, so distant models cost little.

## Consumes

`SourceMesh`, `MODEL_LIMITS` from `@arcward/core`.

## Produces

- `simplifyMesh(mesh: SourceMesh, targetTriangles: number): SourceMesh`: quadric edge collapse that keeps material borders and open edges; deterministic.
- `buildLods(mesh, kind): [SourceMesh, SourceMesh, SourceMesh]` hitting the per-kind triangle ceilings.

## Steps

1. Tests first: triangle counts fall to target, bounds stay within 2%, material ids survive, same input gives the same output, a mesh already under target is returned unchanged.
2. Implement in plain TypeScript. If a `meshoptimizer` release at least 24 days old installs from the registry it may be used behind the same function; record the choice in the log.

## Definition of done

- No mesh with holes or flipped triangles in the tests' checks.
- Timing tests use `measureBudget` from `@arcward/perfkit`.

## Out of scope

Impostors and billboards. Writing files.
