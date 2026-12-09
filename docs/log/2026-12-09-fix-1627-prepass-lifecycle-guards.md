# 2026-12-09 — `fix-1627-prepass-lifecycle-guards` (`PrepassPass` `beginRenderPass` 6-view cleanup, post-success `waterSurfaceDirty` commit & `depthView`/stats guards)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1627  
**Branch:** `antigravity/fix-1627-prepass-lifecycle-guards`

## What changed

1. **All 6 reusable attachment views guarded across `beginRenderPass` throws (`packages/render/src/prepass/pass.ts`):** Moved `#normalAttachment.view`, `#motionAttachment.view`, `#opaqueDepth.view`, and `beginRenderPass(this.#opaqueDesc)` inside `try/finally` (`opaquePass?.end()` + unconditional clear), and did the same for `#waterDepthAttachment.view`, `#waterSurfaceAttachment.view`, `#waterDepthStencil.view`, and `beginRenderPass(this.#waterDesc)`.
2. **Post-success `#waterSurfaceDirty` commit (`packages/render/src/prepass/pass.ts`):** Committed `this.#waterSurfaceDirty = waterDrawers > 0` only after `waterPass` succeeds (`waterCommitted`), ensuring a failed dry-frame clear pass retries cleanly on the next dry frame instead of leaving stale `waterDepth`/`waterSurface` contents permanently uncleared.
3. **Missing `ctx.depthView` & stale stats guards (`packages/render/src/prepass/pass.ts`):** Guarded `encode()` on `!ctx.depthView` and reset `#lastOpaqueDrawers = 0` / `#lastWaterDrawers = 0` at the top of `encode()`.
4. **Regression tests (`packages/render/src/prepass/pass.test.ts`):** Verified all 6 attachment views clear on `beginRenderPass` throw, dry-frame clear retry after throw, and missing `depthView` skip + stats reset.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`434` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run --project node src/prepass/pass.test.ts`: PASS (`1/1` file, `5/5` tests)
