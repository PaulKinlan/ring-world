# 2026-12-09 — `#1304`: `render-fauna` (Wave M3-B `?flags=fauna`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1304` (`Closes #1304`) — GPU-instanced procedural vertex-animated fauna rendering pass (`?flags=fauna`)
- **Branch:** `antigravity/feat-render-fauna`
- **Task spec:** [`docs/tasks/render-fauna.md`](../tasks/render-fauna.md)

## Summary

Implemented the standalone `FaunaPass` (`PASS_ORDER.groundcover + 10 = 250`, behind `FAUNA_FLAG = 'fauna'`, zero edits to `packages/core`, `pnpm-lock.yaml`, or `packages/render/src/index.ts`):

- **5 procedural body plans (`packages/render/src/fauna/meshes.ts`):** `grazer`, `glider`, `shoaler`, `burrower`, and `construct` packed into one shared static vertex/index buffer (`FAUNA_VERTEX_BYTES = 32`), verified with outward clockwise winding (`frontFace: 'cw'`) and part-coded vertices for articulation without skeletal skinning matrices.
- **Zero-allocation `Float64` culling & SoA packing (`packages/render/src/fauna/batch.ts`):** accepts both local `FaunaRenderBatch` arrays and `sim-fauna`'s `FaunaCreatureBuffer` layout (`Float64Array | Int32Array` `ts0`, `Float64Array | Float32Array` `s`, `u`, `h`, `velS`/`velU` or `speedMps`, `gaitPhase` or `phaseOffset`) zero-copy. Wraps seam-crossing ring coordinates in `Float64`, caches tangent `(ds, du)` offsets in pre-allocated `FaunaPackScratch` across Pass 1 & Pass 2, clamps linear albedo to `[0.02, 0.65]`, and writes sorted `64 B` GPU instance records (`MAX_VISIBLE_FAUNA = 2048`) ordered by body plan for <= 5 instanced draws.
- **Coalesced WebGPU WGSL shader (`packages/render/src/fauna/fauna.wgsl`, `pass.ts`):** evaluates per-archetype vertex locomotion cycles (`animTimeS` scaled to `0` when `reducedMotion` is enabled), places each creature on the curved ring via `cylinderCamRelPos` / `cylinderRotateNormal`, tapers instances smoothly across the outer 12% of `FAUNA_DRAW_DISTANCE_M = 420`, coalesces into `ctx.sharedColorPass` before `sceneCopy`, and integrates CSM shadows (`shadowAt`) and GTAO (`ambientAt`).

## Verification & Measurements

All checks executed on the final code (`?flags=fauna` gated, zero raw `performance.now()` in `*.test.ts`):

- `pnpm exec biome check packages/render/src/fauna/` — PASS (`6` files, `0` errors)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/fauna.test.ts` — **PASS (`5/5`)**
  - `packFaunaBatchInto` (`1,024` mixed fauna via `@arcward/perfkit` `measureBudget`): `0.1770 ms` (`normalisedMs = 0.1770 ms`, `factor = 1.00`, budget `< 0.250 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/fauna/pass.browser.test.ts` (Apple WebGPU / Metal 3) — **PASS (`2/2` in `2.34 s`, `0` WebGPU validation errors)**
  - Coalesced 512-fauna `Renderer.frame()` CPU (`measureBudget`): `0.2000 ms` (`normalisedMs = 0.2000 ms`, `factor = 1.00`, `drawn=269`, `calls=5`, `lastCoalesced=true`)
  - Standalone `gpu.fauna` (`GPUQuerySet` `timestamp-query`, `n=16` resolved frames):
    - Laptop (`1920x1080`, `264` drawn, `5` draws): `p50 = 0.0353 ms`, `p95 = 0.0582 ms`, `max = 0.0582 ms` (budget `<= 0.15 ms`)
    - Hero (`2560x1440`, `517` drawn, `5` draws): `p50 = 0.0573 ms`, `p95 = 0.2293 ms`, `max = 0.2293 ms` (budget `<= 0.45 ms`)
- `pnpm --filter @arcward/web build` — PASS (`524` modules, `531 ms`)
