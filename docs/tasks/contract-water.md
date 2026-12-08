---
id: contract-water
title: "Contracts for water: the water query, tile water data and network jobs"
milestone: M1.5
wave: 5
package: packages/core
owns:
  - packages/core/src/water.ts
  - packages/core/src/water.test.ts
  - packages/core/src/worldgen.ts   # additive fields only
  - packages/core/src/messages.ts   # one new job kind and result kind
  - packages/core/src/budgets.ts    # water lines only
  - packages/core/src/index.ts
depends_on: [m1-integration]
critical_path: false
size: S
design: [35-water.md, 23-weather-atmosphere-water.md, 34-rendering-pipeline.md]
---

## Goal

The additive `core` types that let worldgen, sim and render build water in parallel
(35, "The water query" and "Where the code goes"). Merged by the planning agent; run
the whole-workspace typecheck.

## Consumes

`RingPos`, `TileKey`, `TileData`, `Ground`, `GenJob`/`GenResult`, `BUDGETS` as merged.
If `contract-render-hifi` has merged, `PASS_ORDER.water` (280) already exists; this task
does not touch `render-pass.ts`.

## Produces

- `water.ts`:
  - `type WaterKind = 'none' | 'sea' | 'lake' | 'river' | 'stream' | 'groundwater'`
    (`'edited'` is added with digging, M2).
  - `interface WaterSample { kind: WaterKind; surfaceM: number; depthM: number; flowS: number; flowU: number }`
    (surface height in metres above the datum, depth of water over the bed, flow
    velocity in m/s along s and u; `kind: 'none'` has `depthM: 0`).
  - `interface Water { waterAt(ts0: number, s: number, u: number): WaterSample }`, the
    seam beside `Ground`: sim, survey, audio and life ask a `Water`, never worldgen.
  - `WATER_KIND_IDS`: the numeric id of each kind, for typed arrays and shaders.
- `worldgen.ts`, optional fields on `TileData` (old tiles stay valid):
  `waterSurface?: Float32Array` (`TILE_MATERIAL_SAMPLES²`, surface height in metres,
  `NaN` where dry), `waterFlow?: Int8Array` (2 per sample, velocity in units of
  `WATER_FLOW_STEP_MPS = 0.05`, clamped), `waterKind?: Uint8Array` (1 per sample).
- `messages.ts` (`GenJob`, `GenResult` and `GenResultOf` all extended): job kind `genWaterNetwork` (payload: ring key and province id), result
  kind `waterNetwork` (an opaque transferable `ArrayBuffer` plus its byte length; the
  layout belongs to `worldgen-water-network`).
- `budgets.ts`, added to `BUDGETS` in its existing style: `waterAtUs: 2`, `waterNetworkMs: 50`,
  `waterGpuMs: 0.6` (laptop tier; the hero-tier figure of 1.2 ms matches
  `docs/design/34-rendering-pipeline.md` and lives in `GPU_PASS_BUDGETS_MS.hero.water` from
  `contract-render-hifi`).

## Steps

1. Types and constants, with a test for `WATER_KIND_IDS` (unique, stable, `none` = 0)
   and for the flow quantisation round trip.
2. `pnpm check:all` (whole workspace), then "Ready to merge" for the planning agent.

## Definition of done

Whole-workspace typecheck and tests pass; no existing export changes shape.

## Out of scope

Water ops and the fill resolver (they need the edit volume, M2); weather-driven levels
(WA5, open).
