---
id: render-compat-device-limits
title: "Create the device at a chosen feature level, asking for the storage limits the passes need"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/device/device.ts
  - packages/render/src/device/device.test.ts
  - packages/render/src/device/feature-level.ts
  - packages/render/src/device/feature-level.test.ts
depends_on: []
critical_path: false
size: S
design: [50-reach-more-machines.md]
---

## Goal

The renderer can create its device from a compatibility adapter. It asks for the
vertex-stage storage buffer and texture limits its passes need, up to what the adapter
offers, and reports which passes cannot run because the adapter offers too few.

Decision `2026-12-20-build-a-compatibility-level`. Audit: `docs/perf/2026-12-compat-audit.md`
(vertex-stage storage buffers were the largest cause: 43 passes).

## Consumes

`createGpu` and the adapter request in `packages/render/src/device/device.ts`; the pass
list and each pass's binding needs as the audit harness reads them.

## Produces

- `featureLevel: 'core' | 'compatibility'` on device creation (default `core`, today's
  behaviour unchanged).
- `neededVertexStorage(passes)` and the `requiredLimits` built from it, capped at the
  adapter's limits.
- `unsupportedPasses(adapterLimits, passes)`: the passes that still cannot run, for the
  quality level to leave out.

## Steps

1. Tests first: `core` makes the same request as today; `compatibility` asks for no more
   than the adapter offers; a pass needing more than the adapter offers is reported.
2. Build; run the audit with `limits: adapter` and record the result.

## Definition of done

`pnpm check` passes; the audit with adapter limits is in the log with its pass count.

## Out of scope

Choosing the level (`render-compat-level`).
