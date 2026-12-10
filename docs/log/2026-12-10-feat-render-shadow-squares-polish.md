# 2026-12-10 — Shadow-Squares Render Pass Polish (`?flags=shadow-squares`, order `264`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, Milestone PR `#130`)
- **Branch:** `antigravity/feat-render-shadow-squares-polish`
- **Owned Scope:** `packages/render/src/shadow-squares/**` + this new log file.

## What Changed

1. **`packages/render/src/shadow-squares/shadow-squares.wgsl`:**
   - Added IEEE-754 `NaN`/`+Inf`-safe hue-preserving `f32` HDR cap `clampShadowSquaresHdr(rgb, maxHdr)` at the single `fs()` exit (replacing channel-independent `f16` `clamp`, which could preserve `NaN` under Apple Metal 3 fast-math and skew bright diamond-ring/corona hues), plus `NaN`-safe `safeAlpha`.
   - Added explicit `[0.0, 64.0]` pre-`sf16` input sanitization & clamps for `starRgbSafe` (`ss.star1.xyz`), `coronaRadial`, `diamondBurst`, `twilightCol`, `airVeil`, `nearRibShade`, `rimGlow`, `farTint`, and `wireTint` multipliers so `f16` arithmetic cannot overflow to `+Inf`.
   - Enforced strictly ordered `smoothstep(lo < hi)` edge guards (`angRimLo`, `uRimLo`, `farURimLo` with `halfLen >= 1e-4`, `zp >= 1e-4`) and `max(..., 1e-6)`/`max(..., 0.0)` guards on `maxLen`/`minLen` in `vs()` twilight bounds.
2. **`packages/render/src/shadow-squares/pass.ts` & `public.ts` & `types.ts`:**
   - Replaced bare `GPUShaderStage.*` / `GPUBufferUsage.*` globals with safe numeric bitflag fallbacks (`SHADER_STAGE_VERTEX`, `SHADER_STAGE_FRAGMENT`, `BUFFER_USAGE_COPY_DST`, `BUFFER_USAGE_UNIFORM`) so Node/SSR tests run cleanly with zero global WebGPU stubs.
   - Exported prebuilt `SHADOW_SQUARES_SHADER_F16_WGSL` alongside `SHADOW_SQUARES_SHADER_WGSL` and switched `init()` to use the prebuilt constants directly.
   - Added zero-alloc `#lastUploadedUniforms` comparison + `lastUploadedBytes` telemetry (`0`-byte GPU uniform upload on steady-state `reducedMotion` frames), `lastUsedF16` mirror (both surfaced in `getStats()` and reset in `destroy()`), zero-extent (`widthPx <= 0 || heightPx <= 0`) fast-skip guard, and pre-`writeBuffer` `#layout` check.
3. **`packages/render/src/shadow-squares/math.ts`:**
   - Fixed `NaN` debug override fallback in `shouldSkipShadowSquares` and `computeShadowSquaresStateInto` (`cleanFinite(override?.intensity, ...)` / `wireGlintGain` / `twilightGain`) so non-finite overrides cleanly fall back to pass settings instead of collapsing to `0` and silently skipping.
4. **`packages/render/src/shadow-squares/pass.test.ts` & `pass.browser.test.ts`:**
   - Added Node regression test (`vi.unstubAllGlobals()`) pinning zero WebGPU globals, prebuilt `SHADOW_SQUARES_SHADER_F16_WGSL`, `clampShadowSquaresHdr`, ordered `smoothstep` guards, defaulted O'Neill Option B fast-skip, `NaN` debug override fallback, zero-extent fast-skip, `128 B -> 0 B` steady-state `reducedMotion` uniform deduplication, and `lastUsedF16` / `lastUploadedBytes` teardown resets.
   - Added real Apple Metal 3 Chromium WebGPU test verifying prebuilt `f32`/`f16` `getCompilationInfo()` (`0` errors), high-HDR diamond-ring `rgba16float` readback (`0` `NaN`/`+Inf` half-floats), `lastUsedF16`, and `128 B -> 0 B` steady-state `reducedMotion` upload skip with `0` GPU validation errors.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/shadow-squares/`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/shadow-squares/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`1.38 s`; `500x encode(): ms=0.7974 ms, norm=0.7974 ms, perFrame=0.00159 ms` vs `1.5 ms` real budget)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/shadow-squares/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`221 ms`, `0` GPU validation errors, `0` non-finite `rgba16float` half-floats; `1920x1080 f16=true sw=false p50=0.1449 ms p95=0.1466 ms (n=22)` vs `0.25 ms` real 1080p budget)**
