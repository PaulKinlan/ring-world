# 2026-12-10 — Craft Boost Gates Render Pass Polish (`?flags=craft-boost-gates`, order `332`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#131`)
- **Branch:** `antigravity/feat-render-craft-boost-gates-polish`
- **Owned Scope:** `packages/render/src/craft-boost-gates/**` + this new log file.

## What Changed

1. **`packages/render/src/craft-boost-gates/courses.ts`:**
   - Exported `boostGatesOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted/non-finite `bands` on `ends === 'caps'` + case-insensitive `'oneill-banded-v1'` -> `3` pairs `3L+3W`, `0` on Option A `bands < 2` or open rings) and overflow-safe `isBoostGatePosInOneillWindow(ring, pos)` (`0.015` strip-phase seam margin).
   - Updated `generateValleyBoostCourse` to snap generated valley boost gates onto safe land strips on Option B cylinders and `packBoostGatesInto` to exclude any gate sitting inside an Option B glass skylight bay.
   - Froze packed `camRight.w` (`animTimeS`) to `0` under `reducedMotion === true` so steady-state reduced-motion uniforms stay bit-for-bit identical across advancing `timeS`.
2. **`packages/render/src/craft-boost-gates/gates.wgsl`:**
   - Replaced all 3 `discard;` calls (`distFade`, annulus `r2`, reversed-Z depth occlusion) with `return vec4<f32>(0.0);` on this premultiplied-alpha pass (`depthWriteEnabled: false`, `one / one-minus-src-alpha`), restoring Apple Metal TBDR Early-Z.
   - Added `const BG_HDR_CAP: f32 = 1.65;` and IEEE-754 `NaN`/`+Inf`-safe hue-preserving `f32` `clampBoostGateHdr(rgb)` + `NaN`-safe `safeAlpha` at the single `fs()` exit, plus safe pre-`gf16` clamps on `safeDistFade`, `r2`, `ax`, and `ay`.
3. **`packages/render/src/craft-boost-gates/pass.ts`:**
   - Replaced bare `GPUShaderStage.*` / `GPUBufferUsage.*` globals with safe numeric bitflag fallbacks (`SHADER_STAGE_VERTEX`, `SHADER_STAGE_FRAGMENT`, `BUFFER_USAGE_COPY_DST`, `BUFFER_USAGE_UNIFORM`) so Node/SSR runs with zero WebGPU globals.
   - Exported prebuilt `CRAFT_BOOST_GATES_SHADER_F16_WGSL` alongside `CRAFT_BOOST_GATES_SHADER_WGSL` and switched `init()` to use prebuilt constants.
   - Added zero-alloc `#lastUploadedUniforms` / `#lastUploadedFloats` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames, freezing `lightTimeS = 0` under `reducedMotion`), `lastUsedF16` mirror (both reset in `destroy()`), and pre-`writeBuffer` `#layout` check.
4. **`packages/render/src/craft-boost-gates/{courses.test.ts,pass.test.ts,pass.browser.test.ts}`:**
   - Added unit tests pinning defaulted Option B `3L+3W` normalization & course/packing glass-bay exclusion, zero global WebGPU stubs (`vi.unstubAllGlobals()`), zero `discard;`, `clampBoostGateHdr`, `0`-byte steady-state `reducedMotion` upload deduplication, and `lastUsedF16`/`lastUploadedBytes` teardown reset.
   - Added real Apple Metal 3 Chromium WebGPU test verifying prebuilt `f32` & `f16` `getCompilationInfo()` (`0` errors), steady-state `reducedMotion` `0`-byte upload skip, and defaulted Option B glass-bay gate exclusion (`0` instances, `0` uploaded bytes).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/craft-boost-gates/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/craft-boost-gates/ src/frame/passes.test.ts`): **3/3 files, 9/9 PASS (`854 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/craft-boost-gates/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`114 ms`, `0` GPU validation errors, `lastUsedF16 === true`, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B glass-bay `0` instances)**
