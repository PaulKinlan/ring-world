# Task log: `#7023` — Modularize `packages/render/src/building/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7023` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-building-pass-split-7023`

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
- `env -u CI pnpm check --strict --browser=none` — verified on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Targeted/full Chromium WebGPU browser tests and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
