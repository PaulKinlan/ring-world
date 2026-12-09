# 2026-12-09 — Fix #1563: SystemSpacePass re-init/VRAM lifecycle, coalesced viewport fallback, standalone view cleanup, and WGSL limb/zenith guards

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1563
- **Branch:** `antigravity/fix-1563-system-space-lifecycle`

## What changed

1. **`packages/render/src/system-space/pass.ts`**
   - Calls `this.destroy()` and resets `this.#destroyed = false` in `init()` so device-loss recovery no longer permanently bricks `encode()` and repeated `init()` no longer leaks `#uniformBuffer`.
   - Compiles `#pipelineColorOnly` and `#pipelineWithDepth` in parallel via `Promise.all` (`createRenderPipelineAsync` with sync `createRenderPipeline` fallback) and checks `this.#initToken !== token || this.#destroyed` *before* allocating `uniformBuffer`.
   - Sizes coalesced `sharedColorPass` `setViewport`/`setScissorRect` from `hifi.targets?.internalWidth ?? ctx.width` and `hifi.targets?.internalHeight ?? ctx.height` (floored, finite >= 1, function-guarded) so `sharedColorPass` works both with and without `hifi.targets`.
   - Moves standalone `#colorAttachment.view = ctx.colorView` and `beginRenderPass(this.#passDesc)` inside `try / finally` (`pass?.end()` + `#colorAttachment.view = undefined`).
2. **`packages/render/src/system-space/system-space.wgsl`**
   - Added `safeNormalize2` / `safeNormalize3` (`inverseSqrt(max(l2, 1e-12))` + `select(..., l2 > 1e-10)`) replacing unguarded `normalize()` on `p.xy`, camera ray `rd`, and star surface normal `hitN`.
   - Replaced `pow(mu, 0.55)` with `select(0.0, pow(max(mu, 1e-6), 0.55), mu > 1e-6)` to eliminate WGSL `pow(0, y)` UB at the grazing star limb.
   - Gated main-ring and shadow-ring cylinder intersections on `if (aCylRaw > 1e-8)` so rays pointing straight along `±Z` never generate spurious distant cylinder hits.
3. **`packages/render/src/system-space/system-space.test.ts`**
   - Added regression test covering mid-init cancellation (0 buffer leaks), `destroy()` -> re-`init()` recovery, repeated `init()` buffer cleanup, coalesced viewport fallback (`1440×900` and `960×540`), standalone `beginRenderPass` throw view cleanup, and WGSL guard assertions.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`434` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/system-space/` — PASS (`1/1` file, `4/4` tests, `0.0007 ms/call`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts` — PASS (`1/1` file, `2/2` tests, `laptop p50=0.1655 ms, hero p50=0.3664 ms`, `0` WebGPU errors)
