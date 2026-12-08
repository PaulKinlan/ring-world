---
id: contract-render-hifi
title: "Render contracts for the high-fidelity pipeline"
milestone: M1.5
wave: 5
package: packages/core
owns:
  - packages/core/src/render-pass.ts
  - packages/core/src/render-targets.ts
  - packages/core/src/frame-uniforms.ts
  - packages/core/src/quality.ts
  - packages/core/src/budgets.ts
depends_on: [m1-integration]
critical_path: false
size: S
design: [33-visual-target.md, 34-rendering-pipeline.md, 08-performance-and-observability.md, 35-water.md]
---

## Goal

Make the additive contract changes that every M1.5 rendering task builds on, in one small pull request, so the visual tasks can then run in parallel without touching `core` (34, "The frame").

## Consumes

The M1 contracts as merged: `RenderPass`, `PASS_ORDER`, `FrameContext`, `frame-uniforms.ts`, `QualityLevel`, `FRAME_BUDGET_MS`, `BUDGETS`.

## Produces

- `PASS_ORDER` gains `prepare: 20`, `shadows: 50`, `prepass: 150`, `ambient: 160`,
  `sceneCopy: 270`, `reflections: 275`, `water: 280`, `clouds: 310`, `resolve: 800`,
  `post: 850` (trees 220 and ground cover 240 come from `contract-plants`). Lighting
  reads this frame's occlusion and water reads this frame's reflections (34, "Why this
  order").
- `render-targets.ts` (new): names, formats and lifetimes of the shared targets in 34
  ("Targets"): `normalRoughness` (`rgba8unorm`), `motion` (`rg16float`), `sceneCopy`
  (`rgba16float`, written at order 270), `ambient` (`r8unorm`, half resolution, hero),
  `waterSurface` (`rgba16float`, written in the prepass), `reflection` (`rgba16float`,
  written at 275), `history` (two `rgba16float`), plus the
  internal and output sizes, so passes find targets by name through `FrameContext`.
- `RenderPass` gains an optional `prepass(...)` entry: a depth, normal and motion only
  variant that a lit pass offers for order 150 (additive; passes without it are drawn
  only in their lit pass).
- Frame uniforms: previous view-projection, sub-pixel jitter, exposure, internal and
  output resolution, cloud shadow map transform, wind vector, and an art-dial block
  (`hazeScale`, `archBrightness`, `bloom`, `grain`). Additive: new fields at the end.
- `quality.ts`: the per-tier settings table from 34 ("Quality tiers") as data, keyed by
  `QualityLevel`, with a `hero` and a `laptop` entry (decision
  `2026-12-08-visual-quality-tiers`).
- `budgets.ts`: per-pass GPU budgets for both tiers from 34, and `gpuHero: 12` beside
  the existing `gpu: 8` (decision `2026-12-08-hero-gpu-budget`, proposed until Paul
  accepts it; until then the hero numbers are marked provisional in a comment).

## Steps

1. Type tests: every `PASS_ORDER` value is unique; every target name has one format;
   the quality table has every field for every tier.
2. Write the changes as additions only; run the whole workspace type check.
3. Tell the planning thread before merging (it stewards `core`, decision
   `2026-12-08-rr6-m1-scope-and-contracts`).

## Definition of done

- `pnpm check` passes across the workspace with no change to any other package.
- Labelled `contract`; one small pull request.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check contract-render-hifi` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Nothing: this task has no GPU work. State that in the pull request and skip the label.

## Out of scope

Implementing any pass (their own tasks). The water contract fields beyond `sceneCopy`, `waterSurface` and order 280 (from `render-water`, 35).
