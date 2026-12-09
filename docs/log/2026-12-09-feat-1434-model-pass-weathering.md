# 2026-12-09 — Wire colour-free weathering material & lifecycle hygiene into `ModelPass` (`#1434`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1434` (`found`, completes Step 3 of `docs/tasks/render-model-weathering.md` post-`#1125`)
- **Branch:** `antigravity/feat-1434-model-pass-weathering`

## What changed

1. **`packages/render/src/models/model.wgsl.ts`:**
   - Added `MODEL_MATERIAL_GROUP = 3` and wired `buildModelShaderWgsl()` to default to `modelMaterialWgsl(MODEL_MATERIAL_GROUP)` from `packages/render/src/models/material/` (`#1128`) so `ModelPass` renders with culture palettes, ring-condition weathering, edge wear, AO, and province dust/snow/moss/drift cover instead of the placeholder grey-stone surface.
2. **`packages/render/src/models/pass.ts`:**
   - Allocates `models.material` uniform buffer (`MODEL_MATERIAL_UNIFORM_BYTES`) and bind group at `@group(3)` during `init(device, ring)`, binding it in both `prepass()` and `encode()`.
   - Updates material uniforms once on `init`, `setRing(ring)` (using `ring.seed` + `ring.condition`), and `setMaterial(params)` (never per frame; zero steady-state allocations).
   - Guards stale `init()` completions with `#initToken`.
   - Wraps `encode()` render pass in `try/finally` so `pass.end()` always runs and `#color.view`, `#depth.view`, and `#depthReadOnly.view` are unconditionally cleared after every pass.
   - Replaces immediate `#instanceBuffer?.destroy()` on capacity growth with a zero-alloc 2-frame deferred retirement queue (`#retirePrev` / `#retireNow`), flushed once per frame in `#prepare` and drained in `destroy()`.
3. **`packages/render/src/models/pass.test.ts` + `packages/render/src/models/pass.browser.test.ts`:**
   - Added Node lifecycle tests covering material uniform updates, `try/finally` pass closure + attachment view clearing on normal exit and throw, and 2-frame deferred `#instanceBuffer` retirement.
   - Added WebGPU test verifying rendered pixels respond to `setRing()` (`pristine` vs `wrecked`) and `setMaterial({ province })` with 0 validation errors.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `tsc --noEmit` & `biome check .` (`415` files, `0` issues): PASS
- `@arcward/render` Node Vitest `src/models/`: **5/5 files, 38/38 tests PASS** (`677 ms`)
- `@arcward/render` Chromium WebGPU `src/models/pass.browser.test.ts` (Apple Metal 3): **1/1 file, 9/9 tests PASS** (`627 ms`, `4096` instances prepare median `0.245 ms`, `0` validation errors, `0` steady-state GPU allocations)
