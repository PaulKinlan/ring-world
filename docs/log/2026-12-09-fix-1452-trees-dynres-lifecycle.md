# 2026-12-09 — Fix #1452: TreePass TAA dynres sharedColorPass viewport/scissor, zero-base mesh retirement, and pass lifecycle guards

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1452
- **Branch:** `antigravity/fix-1452-trees-dynres-lifecycle`

## What changed

1. **`packages/render/src/trees/pass.ts`**
   - Sized coalesced `sharedColorPass` `setViewport`/`setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` and `ctx.targets?.internalHeight ?? ctx.height` (with finite positive integer guards) so TAA dynamic resolution (`internalWidth < ctx.width`) matches the internal color/depth attachments and never emits an out-of-bounds scissor WebGPU validation error.
   - Wrapped `#prepareCull`'s `ctx.encoder.beginComputePass(this.#computeDesc)` in `try / finally { cpass.end(); }`.
2. **`packages/render/src/trees/meshes.ts`**
   - Always deferred replaced `#vertexBuffer` and `#indexBuffer` destruction onto `#retiredBuffers` (`{ encoder, buffer }`) in `#uploadNow()` even when `res.baseVertex === 0` or `baseIndex === 0`, avoiding synchronous destruction of buffers potentially still referenced by earlier passes on the same encoder.
3. **`packages/render/src/trees/impostors.ts`**
   - Wrapped `bakePending()`'s `encoder.beginRenderPass(this.#passDesc)` in `try / finally` calling `pass.end()` and clearing `#colorAtt0.view` and `#colorAtt1.view` so destroyed layer `GPUTextureView` handles are never retained across frames or atlas growth.
4. **`packages/render/src/trees/shadow-caster.ts`**
   - Wrapped `prepareShadow()`'s `ctx.encoder.beginComputePass(this.#computeDesc)` in `try / finally { cpass.end(); }`.
5. **Tests**
   - `packages/render/src/trees/lifecycle.test.ts`: verified coalesced `sharedColorPass` internal viewport/scissor (`960×540` vs `1920×1080` output), `ImpostorAtlas.bakePending` view cleanup and `pass.end()` on throw, and `TreePass.#prepareCull` + `TreeShadowCaster.prepareShadow` compute-pass `finally` guards on throw.
   - `packages/render/src/trees/meshes.test.ts`: verified deferred retirement of `#vertexBuffer`/`#indexBuffer` when growth occurs at `baseVertex === 0` and `baseIndex === 0`.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`425` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/` — PASS (`6/6` files, `39/39` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts` — PASS (`1/1` file, `8/8` tests, warm encode CPU max `0.085 ms` vs `3 ms` budget)
