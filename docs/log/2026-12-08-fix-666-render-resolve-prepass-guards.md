# 2026-12-08 — Fix #666 (`packages/render` resolve, prepass & scene-copy guards)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #666 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-666-render-resolve-prepass-guards`

## Summary

Proactive audit of `packages/render/src/{surfaces/**,prepass/**,resolve/**,scene-copy/**,wgsl/**}` (`surfaces/` and `wgsl/` audited clean) identified concrete GPU resource leaks, infinite loops, and non-finite input hazards across `resolve/`, `prepass/`, and `scene-copy/`. All were fixed with unit regression tests:

1. **`packages/render/src/resolve/pass.ts`:**
   - `ResolvePass.init()` calls `this.destroy()` before creating new GPU resources and tracks an `#initGen` generation counter so re-init destroys prior `#paramsBuffer`/`#blank` + clears `#bound`, and `destroy()` racing with async `createRenderPipelineAsync` cancels without leaking GPU objects.
   - `clamp01` / `finiteMin` ignore non-finite values in constructor, `setSharpness()`, and `setTuning()`, and `encode()` clamps non-finite/`< 1` `outputWidth`/`outputHeight` to `>= 1` so `ResolveParams` uniforms always remain finite.
   - `destroy()` resets `#reset`, `#wasTaa`, `#written`, and clears `#color.view`.
2. **`packages/render/src/resolve/dynres.ts`:**
   - Constructor validates finiteness on `min`, `max`, `budgetMs`, `step`, `intervalFrames`, `upAt`, `downAt`, `settleFrames`, `minSamples`, and `missedFrameMs` (throwing `RangeError`).
   - `#indexOf(scale)` guards non-finite `initial` / `reset()` scales so `#index` and `scale` can never become `NaN`.
3. **`packages/render/src/resolve/jitter.ts`:**
   - `halton(index, base)` validates integer `base >= 2` (throwing `RangeError`) and returns `0` for non-finite/`<= 0` `index` (eliminating infinite loops).
   - `jitterPhase` handles non-finite `frameIndex` (`0`) and normalizes `-0` to `0`.
   - `jitterNdc` guards non-finite/`< 1` `width`/`height`; `applyJitter` ignores non-finite jitter offsets.
4. **`packages/render/src/resolve/{harness,workbench}.ts`:**
   - `ResolveHarness.read()` wraps `mapAsync`/`getMappedRange` in `try / finally` so staging `GPUBuffer` is always unmapped (guarded) and destroyed on readback failure; constructor/`setScale`/`resize` guard non-finite sizes/scales.
   - `PassTimer.afterSubmit()` in `workbench.ts` wraps readback in `try / finally` with `#destroyed` guard so ring slots never lock permanently on device loss or `destroy()`.
5. **`packages/render/src/prepass/pass.ts` & `packages/render/src/scene-copy/pass.ts`:**
   - `PrepassPass.encode()` sets `#waterSurfaceDirty` inside `finally` so a throw after partial water drawing still clears stale water targets on the next frame; `destroy()` clears cached `GPUTextureView` references.
   - `SceneCopyPass.encode()` skips invalid `src === dst` self-copies; `destroy()` clears cached `GPUTexture` references.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`228` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/ src/wgsl/`: **5/5** files, **52/52** tests PASS (`2.56 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts src/frame/hifi.browser.test.ts`: **3/3** files, **18/18** tests PASS (`2.71 s`)
