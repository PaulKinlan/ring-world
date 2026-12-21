---
id: render-compat-flat-either
title: "Use @interpolate(flat, either) everywhere so shaders build on a compatibility device"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/**/*.wgsl   # @interpolate(flat) lines only
  - packages/render/src/**/*.ts     # @interpolate(flat) inside inline WGSL strings only
  - tools/check/src/compat-wgsl.ts
  - tools/check/src/compat-wgsl.test.ts
depends_on: []
critical_path: false
size: S
design: [50-reach-more-machines.md]
---

## Goal

No shader in the renderer uses `@interpolate(flat)` or `@interpolate(flat, first)`, which
compatibility mode does not support. `@interpolate(flat, either)` gives the same result on
a full device for values that are the same on every vertex of a primitive, which is how
these varyings are used. A repo check stops new ones arriving.

Decision `2026-12-20-build-a-compatibility-level`. Audit: `docs/perf/2026-12-compat-audit.md`.

## Consumes

The audit harness `auditCompatibility` in `packages/render/src/device/compat-audit.ts`
(its `assumeFlatFixed` what-if); the repo check runner in `tools/check`.

## Produces

- Every `@interpolate(flat)` and `@interpolate(flat, first)` becomes
  `@interpolate(flat, either)` (about 99 files on `main` on 2026-12-20; the audit counted
  23 passes on 2026-12-11).
- Repo check `compat-wgsl`: fails on any new `@interpolate(flat)` or `flat, first` in WGSL
  or inline WGSL.
- The audit run without `assumeFlatFixed` reports no `@interpolate(flat)` causes.

## Steps

1. Tests first: the new repo check flags each forbidden form and passes `flat, either`.
2. Read every changed varying once: if any is not the same on all vertices of its
   primitive (so the provoking vertex matters), stop and list it on the issue instead of
   changing it.
3. Change them; run the audit and the render browser tests.

## Definition of done

`pnpm check` passes; no bench baseline moves; the audit's flat count is 0 in the log.

## Out of scope

Storage buffers in vertex shaders (`render-compat-device-limits`); depth reads
(`render-compat-depth-copy`).
