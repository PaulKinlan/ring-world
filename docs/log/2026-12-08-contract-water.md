# 2026-12-08: water contracts in core (contract-water, #319)

Planning thread (Claude). Additive `@arcward/core` change from `docs/tasks/contract-water.md`.

- New `packages/core/src/water.ts`: `WaterKind`, `WaterSample`, the `Water` seam
  (`waterAt(ts0, s, u)`, the place given as for `Ground.heightAt`: level-0 tile index, offset in it, metres across), `WATER_KIND_IDS` (none 0, sea 1, lake 2, river 3, stream 4,
  groundwater 5; stable, only add), `WATER_FLOW_STEP_MPS = 0.05` and
  `quantiseWaterFlow` / `dequantiseWaterFlow` (clamped to ±127, NaN stored as 0), so worldgen
  and render pack and unpack `TileData.waterFlow` the same way.
- `TileData` gains optional `waterSurface`, `waterFlow`, `waterKind`. Old tiles stay valid.
- `GenJob` gains `genWaterNetwork` (`ringKey`, `provinceId`); `GenResult` gains `waterNetwork`
  (`ringKey`, `provinceId`, opaque `data: ArrayBuffer`, `byteLength`). `GenResultOf` maps the
  new job to the new result.
- `BUDGETS`: `waterAtUs: 2`, `waterNetworkMs: 50`, `waterGpuMs: 0.6`.

## Found on the way

- Adding a third `GenJob` kind broke one typecheck outside `core`:
  `packages/transport/src/gen-jobs.browser.test.ts` treated "not genTile" as "genOverview".
  It now narrows on the kind (one line, outside this task's `owns`, needed for the workspace
  to typecheck). Any code that does the same at run time must narrow too; the worldgen worker
  is the place to check when `worldgen-water-network` lands.
- `provinceId` is a plain `number`: core has no province id type yet.
- In this cloud session the browser tests could not start (the pinned Playwright wants
  Chromium build 1255, the container has 1243), so browser tests were verified by CI only.
