# 2026-12-09 — `fix(render/shadows)`: defer `ContactShadowPass` texture destruction across active command buffer (`Closes #1190`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Issue:** `Closes #1190`

## Root cause

`PrepassPass` (order `150`) runs before `ContactShadowsRenderPass` (order `155`) and can bind `ShadowResources.bindGroup` referencing the previous frame's `"contact shadows"` `GPUTextureView`. When `ContactShadowPass` resized (dynamic resolution scaling / viewport change), switched from `high` to `low`, or released its target on `!ctx.prepassRan`, it called `prevTex?.destroy()` / `this.#tex?.destroy()` synchronously inside the same `GPUCommandEncoder`, triggering a live WebGPU validation error on `queue.submit`:

`GPU uncaptured: Destroyed texture [Texture "contact shadows"] used in a submit.`

## Fix

- **`packages/render/src/shadows/contact.ts`:** Adopted the same 2-slot deferred retirement queue (`#retirePrev` / `#retireNow`) used by `CloudShadowMap`:
  - Each `encode()` / `releaseTarget()` flushes `#retirePrev` (textures retired on earlier already-submitted frames) and rotates `#retireNow -> #retirePrev`.
  - Resizing, hero->laptop downgrade, and `releaseTarget()` push the replaced `#tex` onto `#retireNow` instead of calling `.destroy()` synchronously, keeping every earlier bind group in the active `GPUCommandEncoder` valid through `queue.submit(...)`.
  - `destroy()` immediately destroys `#tex`, `#retireNow`, `#retirePrev`, and `#fallbackNr` with zero VRAM leaks.
- **`packages/render/src/shadows/lifecycle.test.ts`:** Verified deferred destruction across hero->laptop downgrade, `!prepassRan`, and dynamic-resolution resize, plus full reclamation on subsequent frames and immediate cleanup on `destroy()`.
- **`packages/render/src/shadows/pass.browser.test.ts`:** Added a live WebGPU regression test binding `ShadowResources.bindGroup` BEFORE `ContactShadowsRenderPass.encode(...)` in the same `GPUCommandEncoder` across dynamic resize (`128×72 -> 96×54`), `high -> low` downgrade, and `prepassRan: false`, asserting `0` WebGPU validation errors.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint`: PASS
- `@arcward/render` Node (`src/shadows/`): PASS
- `@arcward/render` Chromium WebGPU (`src/shadows/pass.browser.test.ts`, `contact.browser.test.ts`, `lit-wiring.browser.test.ts`, `frame/hifi.browser.test.ts`): PASS (`0` GPU errors)
