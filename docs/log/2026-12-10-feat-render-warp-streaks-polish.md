# 2026-12-10 — Warp Streaks Polish (`?flags=warp-streaks`, order 358)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-warp-streaks-polish`
- **Scope:** `packages/render/src/warp-streaks/{model.ts,warp-streaks.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## What Changed
1. **`model.ts`:**
   - Exported `WARP_STREAKS_MAX_HDR = 2.6` (matching `WS_MAX_HDR` in `warp-streaks.wgsl`).
   - Added `floorMod` wrapping for `timeS` and `animPhase` (eliminating `-0` / negative phase on negative timestamps) and rejected array `state` objects cleanly.
2. **`warp-streaks.wgsl`:**
   - Added `WS_MAX_HDR = 2.6` and Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampWarpStreaksHdr(rgb, WS_MAX_HDR)` (zero self-equality checks).
   - Sanitized `ws.params0.x` (`intensity`), `ws.focus.{z,w}`, and `ws.tint.x` with ordered `>= 0.0` + finite upper clamps and clamped `col` via `clampWarpStreaksHdr` before casting to `wsvec3` (`f16`) in `vsWarpStreaks`.
   - Clamped fragment `in.uv.{x,y}` with ordered comparisons and wrapped fragment output in `clampWarpStreaksHdr(..., WS_MAX_HDR)`.
3. **`pass.ts`:**
   - Exported prebuilt `WARP_STREAKS_SHADER_F16_WGSL` and added generation-guarded `shader-f16 -> f32` pipeline compile fallback in `init()`.
   - Fixed standalone render passes missing `applySharedColorViewport(...)` under HiFi dynamic resolution.
   - Resolved `shared` (`shared.hasDepth || shared.hasReadOnlyDepth`) and `sharedPipe` BEFORE requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` and BEFORE `device.queue.writeBuffer(...)`.
   - Switched uniform deduplication to bit-exact `Uint32Array` (`#uniformBits`/`#uploadedUniformBits` + `#hasUploadedUniforms`) and exposed `lastUsedF16` & `lastUploadedBytes` (reset cleanly in `init()`/`destroy()`/`encode()`).

## Verification
- `./node_modules/.bin/biome check packages/render/src/warp-streaks/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/render --project node src/warp-streaks/pass.test.ts src/frame/passes.test.ts`: 2/2 files, 6/6 PASS (`970 ms`, `packUniforms(64f): norm=0.0357 ms` vs `0.10 ms` real budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/warp-streaks/pass.browser.test.ts` (real Apple Metal 3): 1/1 file, 2/2 PASS (`116 ms`, `1920x1080 f16=true software=false p50=0.0725 ms p95=0.0747 ms` vs `0.12 ms` cap, `0` GPU validation errors, `lastUploadedBytes === 0`, `lastUsedF16 === true`)
