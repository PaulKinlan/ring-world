# 2026-12-08 — Wire `AmbientResources` into lit passes (`#158` follow-up)

- **Tool / model:** Antigravity (`gemini-4-hydrogen` / `@render-trees`)
- **Branch:** `antigravity/wire-ambient-resources`
- **Issue / context:** Follow-up to `#158` (`PR #364` `render-ambient`) replacing the zero-binding `ambient-at.wgsl` stub in lit passes with live per-device `AmbientResources` (`@group(2)` / `@group(3)`).

## Changes

- `packages/render/src/terrain/pass.ts`:
  - Replaced `ambientAtWgsl` import & compose slot with `ambientSampleWgsl(AMBIENT_BIND_GROUP)` (`@group(2)`).
  - Replaced the empty `#ambientSlotLayout` / `#ambientSlotBindGroup` placeholder in `init()`, `#drawGeometry()`, and `destroy()` with `AmbientResources.for(device)` (`#ambient`).
- `packages/render/src/groundcover/pass.ts`:
  - Replaced `ambientAtWgsl` with `ambientSampleWgsl(AMBIENT_BIND_GROUP)` (`@group(2)`).
  - Bound `AmbientResources.for(device)` at `AMBIENT_BIND_GROUP` (`2`) in `init()` (`renderLayout`), `prepass()`, and `encode()`, and cleared `#ambient` on `destroy()`.
- `packages/render/src/trees/pass.ts`:
  - Replaced `ambientAtWgsl` with `ambientSampleWgsl(TREE_AMBIENT_BIND_GROUP)` (`@group(3)`, fitting WebGPU `maxBindGroups = 4` alongside `@group(0)=pass`, `@group(1)=bucket`, `@group(2)=shadows`) in both `buildTreeMeshShaderWgsl()` and `buildTreeImpostorShaderWgsl()`.
  - Bound `AmbientResources.for(device)` at `@group(3)` in `init()` (`meshPipelineLayout` & `impostorPipelineLayout`) and `#encodeDraws()` (both mesh and impostor paths, covering prepass and color draws), and cleared `#ambient` on `destroy()`.
- `packages/render/src/ambient/wiring.browser.test.ts`:
  - Asserts WGSL binding slot declarations and shader compilation for terrain, groundcover, tree mesh, and tree impostor pipelines (with stub stripped).
  - Verifies active pixel attenuation on `AmbientResources.setPacked(...)` and restoration on `AmbientResources.clear()` across `TerrainPass`, `GroundCoverPass`, and `TreePass`.
  - Verifies end-to-end `PrepassPass + AmbientPass + TerrainPass + TreePass + GroundCoverPass` rendering at `high` quality and mid-session `AmbientPass.destroy()` safety with zero WebGPU validation errors.

## Checks

- Pending final rebase/merge after `PR #678` (`#675` `render/trees+groundcover`) lands on `main`, followed by headless Metal 3 browser test execution and full off-GPU checks.
