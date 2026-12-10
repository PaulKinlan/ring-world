# 2026-12-10 — Refs `#3000`: Eliminate per-frame allocations & add standalone `applySharedColorViewport` in `noctilucent-clouds`

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/fix-3000-noctilucent-clouds`
- **Issue:** Refs `#3000` (`noctilucent-clouds` half; `mesa-basalt` half fixed in PR `#3254`)

## Summary of Changes

1. **`packages/render/src/noctilucent-clouds/model.ts`:**
   - Added optional mutable `resultOut?: NoctilucentPackResult` parameter to `packNoctilucentCloudsInto` (`writeNoctilucentResult` helper) so every return path mutates a pre-allocated slot with zero per-frame heap allocations (100% backwards-compatible when omitted).
2. **`packages/render/src/noctilucent-clouds/pass.ts`:**
   - Replaced per-frame `NoctilucentPackInput` literal and fresh result allocation in `NoctilucentCloudsPass.encode()` with pre-allocated `#packInput` & `#packResult` fields mutated in-place (clearing `#packInput.ring`/`view` immediately after packing).
   - Added 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass` fallback path (`pr-quality-guards` compliant).
3. **`packages/render/src/noctilucent-clouds/pass.test.ts`:**
   - Pinned exact `resultOut` reference reuse and asserted `fallbackEnc.setViewport(0, 0, 640, 360, 0, 1)` & `fallbackEnc.setScissorRect(0, 0, 640, 360)` on the standalone fallback pass.

## Verification
- `biome check packages/render/src/noctilucent-clouds`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **0 errors in `packages/render/src/noctilucent-clouds/**`** (incl. `pr-quality-guards`)
- `@arcward/render` Node Vitest (`src/noctilucent-clouds/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/noctilucent-clouds/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `120 ms`, `0` GPU validation errors; `f16 = true, sw = false, calls = 1: p50 = 0.5094 ms`)**
