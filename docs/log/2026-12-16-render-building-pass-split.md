# Task log: `#7023` — Modularize `packages/render/src/building/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7023` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-building-pass-split-7023` (`origin/main@fd791fe87` merged)

## Summary

Split the monolithic `packages/render/src/building/pass.ts` (942 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero per-frame allocations, and bit-for-bit identical f32 and f16 WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-942` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/building/pass-shared.ts` | Shared constants, f32/f16 WGSL builders, pipeline target/depth-stencil descriptors, option types, specialization & ghost descriptor builders, cleanup utils | 201 |
| `packages/render/src/building/pass-resources.ts` | Bind-group layout/group creation, GPU mesh/instance/params buffer allocation, frame buffer dirty sync, draw emission, specialization key scan, main pipeline fallback & async launch helpers | 401 |
| `packages/render/src/building/pass.ts` | `BuildingPass` facade, GPU lifecycle (`init`, `destroy`), coalesced/standalone render pass encoding, pipeline specialization cache, factory & default export | 599 |
| `packages/render/src/building/pass-split.test.ts` | Node parity & invariant locks (<= 600 LOC, 0 `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 97 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `BUILDING_SHADER_WGSL`: `953f4ade6e2d5741e051b08ad56e1677c0cbf367392a82e938927345a370bb96`
  - `BUILDING_SHADER_F16_WGSL`: `8cba003d333539cc83d75a2e0c7593a6c3dba5c4b6bb4c04ce37f2b94c473132`
- **Public API parity:** All exports (`BuildingPass`, `createBuildingPass`, default factory, `flag`, `BUILDING_HDR_CAP`, `buildBuildingShaderWgsl`, `BUILDING_SHADER_WGSL`, `BUILDING_SHADER_F16_WGSL`, `BUILDING_PREVIEW_*`, `BuildingPreviewMode`, `BuildingPassOptions`) preserved unchanged from `packages/render/src/building/pass.ts`.
- **Render pass discipline:** Standalone `beginRenderPass` paired directly with `applySharedColorViewport`, depthReadOnly prepass safety (`!hifi.prepassRan`), and literal specialization `constants` reachability preserved cleanly.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/building/pass*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/building/ src/device/pipeline-constants.test.ts src/shadows/producers.test.ts src/worker.test.ts src/sidekick-capture/visibility.test.ts` — 8 files, 72 tests passed (`2.92s`)
- `env -u CI pnpm check --strict --browser=none` — passed on `56ce7fd0b` in `44 s` (10/10 tasks, 24/24 repo checks, `bundle-budget`)

### Stage-2 (Chromium / Apple Metal-3 WebGPU, merged `origin/main@fd791fe87`)

- `env -u CI pnpm check` — passed on `27268448c` in `102 s` (`@arcward/render:test:browser`: `181 passed | 1 skipped` of `182` files, `566 passed | 1 skipped` of `567` tests in `50.13s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — `17 passed (17)` in `31.49s` across all 7 `apple · metal-3` visual reference views:
  - `ref-first-light`: `0.02% changed (14/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-from-the-ridge`: `1.24% changed (717/57600 px, mean delta=0.67, apple · metal-3)`
  - `ref-high-day`: `0.60% changed (347/57600 px, mean delta=3.39, apple · metal-3)`
  - `ref-into-the-ground`: `0.07% changed (41/57600 px, mean delta=3.67, apple · metal-3)`
  - `ref-into-the-star`: `0.17% changed (100/57600 px, mean delta=0.26, apple · metal-3)`
  - `ref-long-dusk`: `0.04% changed (23/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-under-the-plate`: `0.33% changed (189/57600 px, mean delta=1.06, apple · metal-3)`
- Final log commit check: `env -u CI pnpm check` re-run on exact PR head after committing this log update (`CHROMIUM=0`).
