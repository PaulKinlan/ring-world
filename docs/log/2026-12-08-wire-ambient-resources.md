# 2026-12-08 — Wire `AmbientResources` into lit passes (`Refs #158`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/wire-ambient-resources`
- **Issue / context:** Follow-up to `#158` (`PR #364` `render-ambient`) replacing the zero-binding `ambient-at.wgsl` stub in lit passes with live per-device `AmbientResources` (`@group(2)` / `@group(3)`) and refcounted `acquire`/`release`/`destroy` lifecycle matching `ShadowResources`.

## Changes

- `packages/render/src/ambient/resources.ts`:
  - Added refcounted lifecycle (`acquire(device)`, `retain()`, `release()`, `destroy()`, `destroyed`) matching `ShadowResources` so releasing the last lit-pass holder destroys `#paramsBuf` and `#fallbackTex` and evicts the entry from `REGISTRY` cleanly (`terrain/pass-lifecycle.test.ts` exact create/destroy parity), while `setPacked()`/`clear()` are safe no-ops after `destroy()`.
- `packages/render/src/ambient/resources.test.ts`:
  - Node unit test verifying `AmbientResources.acquire`/`retain`/`release`/`destroy`, GPU buffer/texture count parity, post-destroy safety, and clean re-acquisition on the same `GPUDevice`.
- `packages/render/src/terrain/pass.ts`:
  - Replaced `ambientAtWgsl` import & compose slot with `ambientSampleWgsl(AMBIENT_BIND_GROUP)` (`@group(2)`).
  - Replaced the empty `#ambientSlotLayout` / `#ambientSlotBindGroup` placeholder in `init()`, `#drawGeometry()`, and `destroy()` with `AmbientResources.acquire(device)` / `release()`.
- `packages/render/src/groundcover/pass.ts`:
  - Replaced `ambientAtWgsl` with `ambientSampleWgsl(AMBIENT_BIND_GROUP)` (`@group(2)`).
  - Bound `AmbientResources.acquire(device)` at `AMBIENT_BIND_GROUP` (`2`) in `init()` (`renderLayout`), `prepass()`, and `encode()`, and released `#ambient` on `#destroyGpuResources()` / re-`init()`.
- `packages/render/src/trees/pass.ts`:
  - Replaced `ambientAtWgsl` with `ambientSampleWgsl(TREE_AMBIENT_BIND_GROUP)` (`@group(3)`, fitting WebGPU `maxBindGroups = 4` alongside `@group(0)=pass`, `@group(1)=bucket`, `@group(2)=shadows`) in both `buildTreeMeshShaderWgsl()` and `buildTreeImpostorShaderWgsl()`.
  - Bound `AmbientResources.acquire(device)` at `@group(3)` in `init()` (`meshPipelineLayout` & `impostorPipelineLayout`) and `#encodeDraws()` (both mesh and impostor prepass + color draws), and released `#ambient` on `destroy()`.
- `packages/render/src/ambient/wiring.browser.test.ts`:
  - Asserts WGSL binding slot declarations and shader compilation for terrain, groundcover, tree mesh, and tree impostor pipelines (with `@ambient-stub-begin` stripped).
  - Verifies active pixel attenuation on `AmbientResources.setPacked(...)` and restoration on `AmbientResources.clear()` across `TerrainPass` (`heightM = 0`, `h = 14`), `GroundCoverPass` (`heightM = 25 > WATER_LEVEL_M`, `h = 26.8`), and `TreePass`.
  - Verifies end-to-end `PrepassPass + AmbientPass + TerrainPass + TreePass + GroundCoverPass` rendering at `high` quality and mid-session `AmbientPass.destroy()` safety with zero WebGPU validation errors.

## Checks

- **Headless Chromium Metal 3 targeted suite** (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/ src/shadows/lit-wiring.browser.test.ts src/terrain/pass.browser.test.ts src/groundcover/pass.browser.test.ts src/trees/pass.browser.test.ts src/frame/hifi.browser.test.ts`): **7/7 files, 45/45 tests PASS in 7.83 s** (`0` skipped), including `ambient/wiring.browser.test.ts` (`3/3`), `ambient/pass.browser.test.ts` (`6/6`), `shadows/lit-wiring.browser.test.ts` (`3/3`), `terrain/pass.browser.test.ts` (`17/17`), `groundcover/pass.browser.test.ts` (`6/6`), `trees/pass.browser.test.ts` (`6/6`), and `frame/hifi.browser.test.ts` (`4/4`).
- **Post-merge `pnpm check`** (`node tools/check/src/cli.ts && turbo run typecheck lint test --affected`): **6/6 tasks PASSED in 54.287 s**:
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
  - `@arcward/render:typecheck`, `@arcward/render:lint`, `@arcward/render:test`: **116/116 files, 622/622 tests PASS in 14.54 s** (includes `src/terrain/pass-lifecycle.test.ts` `2/2` and `src/ambient/resources.test.ts` `1/1`)
  - `@arcward/web:typecheck`, `@arcward/web:lint`, `@arcward/web:test`: **46/46 (`275/275`, 33.13 s) + 15/15 (`83/83`, 19.46 s) PASS**
- **`@arcward/web build`** (`pnpm --filter @arcward/web build`): **PASS in 336 ms** (`0` errors).
