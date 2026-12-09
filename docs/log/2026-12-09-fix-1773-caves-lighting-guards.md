# 2026-12-09 — Fix #1773: `render/caves-lighting` WGSL `u32`/smoothstep guards, finite packing, sync pipeline fallback, and isolated cleanup

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1773-caves-lighting-guards`
**Issue:** `#1773`

## What changed
- **`packages/render/src/caves-lighting/caves-lighting.wgsl`**:
  - Guarded `shaftCount` and `pointCount` float-to-`u32` casts with `max(..., 0.0)` to prevent negative float-to-`u32` WGSL UB.
  - Added `if (shOrig.w <= 1e-4) { continue; }` and `let radiusM = max(shOrig.w, 1e-3);` so both shaft `smoothstep(radiusM * 0.2, radiusM * 1.4, beamPerp)` and `smoothstep(expandR * 0.45, expandR * 1.8, horizDist)` satisfy strictly ascending `low < high` even on zeroed or degenerate uniforms.
- **`packages/render/src/caves-lighting/types.ts`**:
  - Required `Number.isFinite` on `sh.radiusM`, `headlamp.{radiusM,intensity}`, and `pt.{radiusM,intensity}`, clamped tiny radii with `Math.max(..., 1e-3)` before `1 / (r * r)` to prevent `Infinity` underflow division, and sanitized `colorRgb` channels via `finiteNonNeg()` (preserving valid `0` channels while rejecting `NaN`/`Infinity`/`< 0`).
- **`packages/render/src/caves-lighting/pass.ts`**:
  - Added synchronous `device.createRenderPipeline(pipelineDesc)` fallback in `init()` when `createRenderPipelineAsync` is absent.
  - Wrapped `paramsBuffer?.destroy()` in `try/catch` inside both `init()` error cleanup and `destroy()` so lost-device throws cannot abort clearing remaining GPU handles.
  - Validated `targets.internalWidth`/`internalHeight` (`Number.isFinite(...) && >= 1`) before preferring them over `ctx.width`/`ctx.height` on shared color passes.
  - Guarded degenerate `ring.circumferenceM <= 0` / `ring.widthM <= 0` in `encode()` before calling `lightAtInto()`.
  - Nested `try { rp?.end(); } finally { this.#colorAttachment.view = ... }` so a throwing `end()` cannot leave `#colorAttachment.view` pinned.
- **`packages/render/src/caves-lighting/caves-lighting.test.ts`**:
  - Added unit regression test covering WGSL guards, non-finite/tiny-radius uniform packing, sync pipeline fallback, zero/NaN `targets` fallback, throwing `rp.end()` view cleanup, degenerate ring skip, and throwing `destroy()` isolation.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`450` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/caves-lighting/caves-lighting.test.ts`: PASS (`1/1` file, `6/6` tests, `11 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `426 ms`, `warm frame encode best=0.175 ms` vs `<= 0.35 ms hero / 0.20 ms laptop` budget, `0` WebGPU validation errors)
