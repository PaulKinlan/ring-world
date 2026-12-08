---
id: core-contracts
title: "Shared contracts in @arcward/core"
milestone: M1
wave: 0
package: packages/core
owns:
  - packages/core/**
depends_on: [repo-scaffold]
critical_path: true
size: M
design: [04-rendering.md, 05-architecture.md, 07-world-addresses.md, 08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

Write the types, constants and buffer layouts that every other package builds against,
so that wave 1 can start in parallel without guessing names.

## Consumes

Plan sections 3 to 10, above all section 5 (the sketches to turn into code).

## Produces

One file per concept in `packages/core/src/`, re-exported from `index.ts`:
`ids.ts`, `ring-spec.ts`, `coords.ts` (constants and `RingPos`/`TileKey` helpers:
`absS(pos, circumferenceM)`, `fromAbsS(absS)`, `deltaS(a, b, circumferenceM)` (the only way to subtract positions along the ring), `tilesAround(level, circumferenceM)`,
`wrapTs(ts, level, circumferenceM)`, `parentKey`, `childKeys`), `worldgen.ts`
(`TileData`, `OverviewData`, `CoarseSample`, and `Ground` with `heightAt` and `sweepCapsule`),
`light.ts`, `address.ts`, `obs.ts`, `render-pass.ts`, `frame-uniforms.ts` (WGSL struct text plus byte offsets and
a `writeFrameUniforms(view, out: Float32Array)` helper), `messages.ts` (all messages in
plan section 6, `v: 1`, discriminated on `type`), `layouts/input-snapshot.ts` and
`layouts/view-snapshot.ts` (byte offsets, `BYTES`, and allocation-free `write*` and
`read*` functions implementing the seqlock), `flags.ts`, `budgets.ts`.

`core` has no dependencies and no side effects. It may contain small pure helpers
(coordinate maths, seqlock read and write) but no algorithms that belong elsewhere.

## Steps

1. Types and constants, as in the plan. Keep names exactly unless there is a real
   problem; list any change in the PR description.
2. Tests: coordinate helpers (wrapping at `ts = 0` and at the last tile, for every
   level and for each preset circumference), seqlock write/read round trip, a
   torn-read test (reader sees odd `seq` → retries), frame-uniform offsets match the
   WGSL struct's alignment rules.
3. `AGENTS.md`: how to propose a contract change (separate `contract` PR).

## Definition of done

- All files exist and type-check; tests pass; `core` has zero dependencies.
- Every message type in plan section 6 exists.
- Log file. PR labelled `contract`.

## Out of scope

Implementations of anything (rng, noise, worldgen, transport...).
