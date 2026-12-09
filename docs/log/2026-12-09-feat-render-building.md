# 2026-12-09 — `#1366`: `render-building` (Wave M4-C `?flags=building`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1366` (`Closes #1366`) — GPU-instanced weathered modular building structures pass (`?flags=building`)
- **Branch:** `antigravity/feat-render-building`
- **Task spec:** [`docs/tasks/render-building.md`](../tasks/render-building.md)

## Summary

Implemented the auto-discovered `BuildingPass` (`PASS_ORDER.terrain + 12 = 212`, behind `BUILDING_FLAG = 'building'`, zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or sibling pass directories):

- **5 modular architectural part meshes (`meshes.ts`):** `timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, and `shelter-beacon` packed into one shared static vertex/index buffer (`BUILDING_VERTEX_BYTES = 32`), verified with outward clockwise winding (`frontFace: 'cw'`) and chamfer/cornice/gusset geometry.
- **Zero-copy `sim-building` contract & `Float64` culling (`types.ts`, `batch.ts`):** Accepts `@arcward/sim`'s `BuildingPartInstanceBuffer` (`partKindId`, `scaleX/Y/Z`, `enclosed`, `patina`, `seed`) and `BuildingStateSnapshot` (`parts`) zero-copy as well as `buildBuildingBatchFromItems`, wraps ring coordinates cleanly across `s = 0` (`9.6e11 m`) via `deltaPosS` in `Float64`, clamps province PBR tints to `[0.02, 0.65]`, and writes sorted `64 B` GPU instances grouped by part kind (`<= 5` instanced draws).
- **Coalesced WebGPU pass (`building.wgsl`, `pass.ts`):** Evaluates non-uniform inverse-transpose scaling + curved ring placement (`cylinderCamRelPos`, `cylinderRotateNormal`), smooth outer 12% horizon taper, reversed-Z depth compare `'greater'`, `shadowAt`, TAA-dynres-safe `ambientAt`, procedural weathering grain, steady warm enclosed-beacon core illumination (`0` flashing), and `ctx.sharedColorPass` coalescing (`hasDepth` guarded).

## Verification & Measurements

All checks executed on the final code (`0` raw `performance.now()` in `*.test.ts`):

- `pnpm exec biome check packages/render/src/building/` — PASS (`6` files, `0` errors)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/building/building.test.ts` — **PASS (`5/5`)** (`pack 1024 parts = 0.1784 ms`, `normalisedMs = 0.1784 ms`, `factor = 1.00`, budget `< 0.250 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts` (Apple WebGPU / Metal 3) — **PASS (`2/2` in `2.18 s`, `0` WebGPU validation errors)**
  - `512` parts `Renderer.frame()` CPU (`measureBudget`): `0.2350 ms` (`normalisedMs = 0.2350 ms`, `factor = 1.00`, `drawn=512`, `calls=5`, `lastCoalesced=true`)
  - Standalone `gpu.building` (`GPUQuerySet` `timestamp-query`, `n=16` frames):
    - Laptop (`1920x1080`, `512` drawn, `5` calls): `p50 = 0.0312 ms`, `p95 = 0.0330 ms` (budget `<= 0.15 ms`)
    - Hero (`2560x1440`, `1,024` drawn, `5` calls): `p50 = 0.0704 ms`, `p95 = 0.3780 ms` (budget `<= 0.35 ms`)
- `pnpm turbo run typecheck lint --affected` — PASS (`4/4` tasks)
- `pnpm --filter @arcward/web build` — PASS (`553` modules, `759 ms`)
