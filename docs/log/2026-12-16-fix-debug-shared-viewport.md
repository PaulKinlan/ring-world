# 2026-12-16: Pair `applySharedColorViewport()` in `debug` and `shader-debug` passes (#6839)

## Summary

Paired standalone `beginRenderPass(...)` with `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` in both `packages/render/src/debug/pass.ts` and `packages/render/src/shader-debug/pass.ts` so both scene-space inspection passes respect scaled internal render targets (dynamic resolution and mobile DPR scaling) instead of rendering against unscaled textures (`Refs #5374`, `Closes #6839`).

## Changes

- `packages/render/src/debug/pass.ts` (`340` LOC): imported `applySharedColorViewport` and `HifiFrameContext` from `../frame/hifi-hooks.ts` and invoked `applySharedColorViewport(...)` immediately after `ctx.encoder.beginRenderPass(this.#desc)`.
- `packages/render/src/shader-debug/pass.ts` (`354` LOC): imported `applySharedColorViewport` and `HifiFrameContext` from `../frame/hifi-hooks.ts` and invoked `applySharedColorViewport(...)` immediately after `ctx.encoder.beginRenderPass(this.#passDesc)`.
- `packages/render/src/debug/pass.test.ts` and `packages/render/src/shader-debug/pass.test.ts`: added mock `GPURenderPassEncoder.setViewport` / `setScissorRect` tests verifying scaled `targets.internalWidth`/`internalHeight`, unscaled `ctx.width`/`ctx.height` fallback, and zero redundant calls when dimensions are omitted.

## Verification

- Stage-1 off-GPU checks (`0` Chromium): `biome check`, `pnpm --filter @arcward/render typecheck`, `pnpm --filter @arcward/render test:node`, `node tools/check/src/cli.ts --skip-bundle-budget`, and `env -u CI pnpm check --strict --browser=none`.
- Stage-2 full browser + Metal-3 visual reference check queued on `[chromium-slot]`.
