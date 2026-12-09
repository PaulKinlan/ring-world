# 2026-12-09 — Fix #1498: WorldMarkingsPass prepassRan gating, ShadowResources flush, beginRenderPass view cleanup, and WGSL dims clamping

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1498
- **Branch:** `antigravity/fix-1498-world-markings-guards`

## What changed

1. **`packages/render/src/world-markings/pass.ts`**
   - Gated `targets.views.normalRoughness` binding on `hifiCtx.prepassRan !== false` so frames where `PrepassPass` did not run never read stale/uninitialized `normalRoughness` normals and instead fall back cleanly to depth-gradient normal reconstruction (while preserving standalone harnesses that manually populate `normalRoughness` with `prepassRan === undefined`).
   - Added `this.#shadows.flush()` before `beginRenderPass` / `setBindGroup(1, this.#shadows.bindGroup)`.
   - Moved `ctx.encoder.beginRenderPass(this.#passDesc)` inside `try` (`let pass: GPURenderPassEncoder | null = null`) so `#colorAttachment.view` is cleared in `finally` even if `beginRenderPass` throws.
2. **`packages/render/src/world-markings/decal.wgsl`**
   - Clamped `dims - vec2<i32>(1, 1)` and `nrDims - vec2<i32>(1, 1)` with `max(..., vec2<i32>(0, 0))` in both `fs()` and `reconstructDepthNormal()`.
3. **`packages/render/src/world-markings/pass.test.ts`**
   - Added regression tests verifying `prepassRan === false` falls back off `targets.views.normalRoughness` (rebuilding bind groups on `true -> false -> true`) and verifying `#colorAttachment.view` is cleared in `finally` across both draw throws and `beginRenderPass` throws.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`428` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/world-markings/` — PASS (`2/2` files, `9/9` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/world-markings/pass.browser.test.ts` — PASS (`1/1` file, `2/2` tests, `1920x1080 hifi 64 decals p50=0.080 ms p95=0.081 ms`, `0` WebGPU errors)
