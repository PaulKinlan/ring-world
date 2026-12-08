---
id: render-reflections
title: "Screen-space reflections with a sky and arch probe"
milestone: M1.5
wave: 7
package: packages/render
owns:
  - packages/render/src/reflections/**
  - packages/render/workbench/reflections.html
  - tools/bench/gpu-checks/render-reflections.ts
depends_on: [render-hifi-integration, render-atmosphere-hifi, render-taa]
critical_path: false
size: M
design: [33-visual-target.md, 34-rendering-pipeline.md, 35-water.md]
---

## Goal

A still lake doubles the arch and the far shore (33 pillar 8). One reflection service that water (35) and wet surfaces use.

## Consumes

Depth, `normalRoughness`, `sceneCopy`, `waterSurface`, `motion`; sky-view table and arch function from the sky and atmosphere passes; `PASS_ORDER.reflections`.

## Produces

- `reflections/probe.ts`: a small sky-and-arch cube (or octahedral) probe, refreshed when
  the light changes, with pre-filtered roughness levels.
- `reflections/ssr.wgsl` + `pass.ts` (order 275, after the scene copy at 270 and before
  water at 280): hierarchical-depth screen-space march against `sceneCopy` (half
  resolution on laptops), roughness-aware, temporal resolve, falling back to the probe at
  screen edges and misses. It traces from wet opaque surfaces (adding the result to scene
  colour) and from the water surface in `waterSurface` (into the `reflection` target).
- `reflections/reflection-at.wgsl`: the `reflectionAt(...)` include the water pass calls
  at 280 (stub from `render-hifi-integration`; this task replaces its body).

## Steps

1. Tests on the mirror: a flat mirror reflects a known screen point to the right texel;
   misses fall back smoothly (no hard edge in a synthetic scene).
2. Reference: the demo's `reflection()`, which shows why the water point must come
   from the plane, not from a half-precision distance (see its log).

## Definition of done

- Tests pass; the software capture of a lake shows the far shore and the arch reflected.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-reflections` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Reflections GPU time (laptop 0.2 ms, hero 0.5 ms); screenshots of `ref-first-light` with and without.

## Out of scope

Planar reflections for still lakes (hero, `render-water` decides). Reflections of things off screen beyond the probe.
