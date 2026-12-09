# 2026-12-09 — `fix-1608-micro-life-guards` (`MicroLifePass` post-compile buffer alloc, WGSL guards, finite `view.h`, partial-`targets` fallback & `beginRenderPass` view cleanup)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1608  
**Branch:** `antigravity/fix-1608-micro-life-guards`

## What changed

1. **Post-compile `paramsBuffer` allocation (`packages/render/src/micro-life/pass.ts`):** Moved `device.createBuffer(...)` after async pipeline compilation passes `this.#initToken !== token`, ensuring zero VRAM is allocated on failed or cancelled `init()` calls.
2. **Coalesced viewport fallback, `view.h` sanitization & standalone view cleanup (`packages/render/src/micro-life/pass.ts`):**
   - Sanitized `camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0` before blend and torus-wrap calculations.
   - Guarded `targets.internalWidth`/`internalHeight` with finite `>= 1` checks before overriding `ctx.width`/`ctx.height` in coalesced `sharedColorPass`.
   - Moved `#colorAttachment.view = ctx.colorView` and standalone `beginRenderPass(this.#passDesc)` inside `try/finally` (`rp?.end()` + unconditional `#colorAttachment.view = undefined`).
3. **WGSL divisor, projection & depth-dimension guards (`packages/render/src/micro-life/micro-life.wgsl`):**
   - Clamped `boxXY = max(ml.box.x, 1e-4)` and `boxZ = max(ml.box.y, 1e-4)` before drift divisions.
   - Tightened `centerClip.w <= 1e-6` (from `<= 0.0`) to avoid `1.0 / centerClip.w` overflow to `Infinity`.
   - Guarded `textureLoad(depthTex, ...)` with `if (depthDims.x > 0 && depthDims.y > 0)` in `vs` and `if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0); }` in `fs`.
4. **Regression tests (`packages/render/src/micro-life/pass.test.ts`):** Verified zero buffer allocation on pipeline failure/cancelled async init, invalid/partial `targets` viewport fallback, `#colorAttachment.view` clearing on `beginRenderPass` throw, and all WGSL guards.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`434` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run --project node src/micro-life/`: PASS (`2/2` files, `10/10` tests)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/micro-life/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `warm frame CPU best = 0.140 ms` vs `0.5 ms` budget, `0` WebGPU errors)
