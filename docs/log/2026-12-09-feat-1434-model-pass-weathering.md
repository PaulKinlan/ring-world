# 2026-12-09 — Wire colour-free weathering material, `setManifest()` `ModelStore` streaming, & WGSL NaN guards into `ModelPass` (`#1434`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1434` (`found`, completes Step 3 of `docs/tasks/render-model-weathering.md` post-`#1125` and bridges `#1100` `ModelStore` for `#1116` `models-integration`, layered cleanly on top of `#1442`)
- **Branch:** `antigravity/feat-1434-model-pass-weathering`

## What changed

1. **`packages/render/src/models/model.wgsl.ts`:**
   - Added `MODEL_MATERIAL_GROUP = 3` and wired `buildModelShaderWgsl()` to default to `modelMaterialWgsl(MODEL_MATERIAL_GROUP)` from `packages/render/src/models/material/` (`#1128`) so `ModelPass` renders with culture palettes, ring-condition weathering, edge wear, AO, and province dust/snow/moss/drift cover instead of placeholder grey stone.
   - Guarded zero-length & solar-opposition normalizations (`rotN`, `in.normal`, `frame.sunDir.xyz`, `L + V`) with clamped `inverseSqrt(max(len2, 1e-8))` (zero eager-`select()` `inverseSqrt(0.0)` UB) and added `frame.viewport.zw` fallback when `frame.internalSize <= 0.5`.
2. **`packages/render/src/models/pass.ts`:**
   - Preserves all `#1442` coalescing/lifecycle work intact (`sharedColorPass`, TAA dynres viewport/scissor, 2-frame deferred `#instanceBuffer` retirement, `#initGen` fencing, OOM rollback, `try/finally` view cleanup — also moves standalone view writes inside `try`).
   - Allocates `models.material` uniform buffer (`MODEL_MATERIAL_UNIFORM_BYTES`) and bind group at `@group(3)` strictly *after* async pipeline compilation passes `#initGen` (zero leaked buffers on cancelled/failed `init`), binding it in `prepass()`, coalesced `encode()`, and standalone `encode()`. Updates uniforms once on `init`, `setRing(ring)` (`ring.seed`, `ring.condition`), and `setMaterial(params)` (never per frame).
   - Adds `setManifest(manifest, opts?)` backed directly by `createModelStore` (`./store.ts`) — triggers lazy `store.request(id, lod)` once per missing model (with eviction-counter reset), draws directly from resident `GpuModelBuffers` with zero double-upload and full `BUDGETS.modelsVramMb` LRU VRAM accounting, and re-creates the store automatically on device-loss re-`init()`.
3. **`packages/render/src/models/pass.test.ts` + `packages/render/src/models/pass.browser.test.ts`:**
   - Preserves all `#1442` tests and adds Node unit tests covering `@group(3)` material binding/on-change-only writes/cancelled-init cleanup, WGSL NaN/viewport guards, and streaming + drawing a real published `.glb` from `assets/models/manifest.json` via `setManifest()`.
   - Adds WebGPU test in `pass.browser.test.ts` verifying rendered pixels respond to `setRing()` (`pristine` vs `wrecked`) and `setMaterial({ province })` with `0` validation errors and `0` steady-state GPU allocations.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `tsc --noEmit` & `biome check .` (`429` files, `0` issues): PASS
- `@arcward/render` Node Vitest `src/models/`: **5/5 files, 40/40 tests PASS** (`406 ms`)
- `@arcward/render` Chromium WebGPU `src/models/pass.browser.test.ts` (Apple Metal 3): **1/1 file, 9/9 tests PASS** (`676 ms`, `4096` instances prepare median `0.245 ms`, `0` validation errors, `0` steady-state GPU allocations)
