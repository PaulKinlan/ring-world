# 2026-12-10 — Shadows Render Pipeline Polish (`packages/render/src/shadows/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-shadows-polish`
- **Scope:** Strictly `packages/render/src/shadows/**` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, other render passes, prior logs, or `pnpm-lock.yaml`.

## What changed

1. **Metal-3-fast-math-safe ordered-comparison `NaN` guards (`contact.wgsl`, `heightfield-march.wgsl`):**
   - `contact.wgsl`: replaced `if (frame.sunDir.z <= 0.0 || frame.sunDir.w <= 0.0)` with `if (!(frame.sunDir.z > 0.0) || !(frame.sunDir.w > 0.0))` and `dot(rawN, frame.sunDir.xyz) <= 0.0` with `!(dot(rawN, frame.sunDir.xyz) > 0.0)` so `NaN` sun vectors or normals take the safe early-out writing `1.0` (unshadowed) instead of marching with `NaN`. Sanitized `traceContactShadow` output with `let vis = f32(hf(1.0) - occ); return select(1.0, clamp(vis, 0.0, 1.0), vis >= 0.0);`.
   - `heightfield-march.wgsl`: guarded coarse `beyond.r` with `hf(select(1.0, clamp(beyond.r, 0.0, 1.0), beyond.r >= 0.0))` and sanitized `r.fullVis` / `r.farVis` with ordered `>= 0.0` `select(1.0, clamp(v, 0.0, 1.0), v >= 0.0)` before `textureStore(outShadow, ...)` and `textureStore(outFar, ...)`.
2. **Zero bare WebGPU enum globals (`resources.ts`, `cascade-part.ts`, `casters.ts`, `contact.ts`, `function-source.ts`, `heightfield.ts`):**
   - Replaced all bare `GPUShaderStage.*`, `GPUBufferUsage.*`, and `GPUTextureUsage.*` references across all 6 runtime modules with `typeof GPU... !== 'undefined'` spec bitflag fallbacks so the entire shadow subsystem runs in Node / headless harnesses without global WebGPU enum stubs.
3. **Bit-exact `ShadowResources.flush()` deduplication & telemetry (`resources.ts`, `pass.ts`, `contact-pass.ts`):**
   - Added a zero-allocation `Uint32Array` view over `uniformData` and `#lastUploadedBits` cache in `ShadowResources.flush()` so redundant `markDirty()` calls with unchanged uniform bits (such as stationary active cascades) upload `0` bytes (`lastUploadedBytes === 0`). Reset `#hasUploadedUniforms` and `#lastUploadedBytes` on `destroy()`.
   - Exposed `lastUploadedBytes` on `ShadowResources`, `ShadowsPass`, and `ContactShadowsRenderPass`.
4. **`shader-f16 -> f32` compute fallback & `lastUsedF16` mirrors (`contact.ts`, `contact-pass.ts`, `heightfield.ts`, `pass.ts`):**
   - Wrapped synchronous `shader-f16` shader/pipeline creation in `ContactShadowPass` and `HeightfieldPart` inside `try / catch`, falling back cleanly to `CONTACT_SHADER_WGSL` / `HEIGHTFIELD_MARCH_WGSL` (`usingF16 = false`) if a driver rejects `shader-f16` compilation.
   - Exposed `lastUsedF16` telemetry mirrors on `ContactShadowPass`, `ContactShadowsRenderPass`, `HeightfieldPart`, and `ShadowsPass` (reset to `false` on `destroy()`).
5. **Tests (`lifecycle.test.ts`, `producers.test.ts`, `contact.browser.test.ts`, `heightfield.browser.test.ts`):**
   - Added Node unit tests covering Metal 3 ordered `NaN` guards, zero-stub execution with `GPUBufferUsage`/`GPUTextureUsage`/`GPUShaderStage` deleted, bit-identical `ShadowResources.flush()` `0`-byte deduplication, and `f16 -> f32` compile fallback + `lastUsedF16` mirrors.
   - Extended real Apple Metal 3 WebGPU browser tests verifying `lastUsedF16` and `NaN` `sunDir` early-out returning `255` (`1.0`) across all `128×72` pixels with `0` GPU validation errors.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/shadows/`: **34 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/shadows/ src/frame/passes.test.ts`: **10/10 files, 91/91 PASS** (`2.47 s`; WASM SIMD `cascades = 0.519 us`, `spheres1k = 5.47 us`, `aabbs1k = 11.94 us`)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/shadows/contact.browser.test.ts src/shadows/heightfield.browser.test.ts src/shadows/cascade-part.browser.test.ts src/shadows/pass.browser.test.ts src/shadows/lit-wiring.browser.test.ts`: **5/5 files, 23/23 PASS on `apple metal-3` (`2.73 s`, `0` GPU validation errors; `[hf shadow] row u=0: 248/248 texels within 0.1 of the mirror, worst 0.013, edge 117/117`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,169` modules, `1.23 s`)**
