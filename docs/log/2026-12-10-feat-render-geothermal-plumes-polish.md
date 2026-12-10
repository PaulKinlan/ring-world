# 2026-12-10 — M3 Geothermal Plumes & Fumarole Steam Polish (`?flags=geothermal-plumes`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)  
**Branch:** `antigravity/feat-render-geothermal-plumes-polish`  
**Scope:** Strictly `packages/render/src/geothermal-plumes/**` plus this session log.

## Summary of Changes

1. **Defaulted O'Neill Option B (`3L+3W`) Normalization, Drift Seam Exclusion & Multi-Tile Helper (`placement.ts`):**
   - Added `GEOTHERMAL_PLUMES_HDR_CAP = 1.85`, `geothermalPlumesOneillBandPairCount(ring)` (via shared `windowBandPairCount(ring)`, normalizing even `6`, odd `3`, and defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` with omitted/non-finite `bands` -> `3` pairs; Option A `bands <= 1` & open rings -> `0`), `isGeothermalInOneillWindow(ring, worldS, marginM = 60)`, and multi-tile `isGeothermalPosInOneillWindow(ring, pos, marginM = 60)` (`absS(pos)` across `ts0 * TILE_BASE_M + s`).
   - Fixed the defaulted Option B seam-margin bypass (`(ring.bands ?? 1) >= 2` was false when `bands` was omitted) and added an `8 m` per-puff drift window guard inside `packGeothermalPlumesInto` so wind-drifted steam puffs stay strictly outside Option B glass bays.
2. **Hue-Preserving `NaN`-Safe HDR Cap, Early-Z Zero-`discard;` & Safe `shader-f16` Pre-Cast Clamps (`geothermal-plumes.wgsl`):**
   - Added `const GP_HDR_CAP: f32 = 1.85;` and `fn clampGeothermalHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32>` (zeroing `NaN`/negative channels and scaling hue-preservingly when `max(r, g, b) > cap`), fed via `gpParams.config.w = GEOTHERMAL_PLUMES_HDR_CAP`.
   - Replaced hue-shifting vertex `min(..., vec3<f32>(1.85))` and uncapped fragment `rimBoost` with `clampGeothermalHdr`, added explicit finite pre-cast clamps (`bodyCol` in `[0, 64]`, `rotUv` in `[-1.5, 1.5]`, `seed`/`mieBoost` in `[0, 1]`) before `gpf16`/`gpvec3` casts, and replaced both `discard;` statements in `fsGeothermalPuff` with Early-Z-friendly zero-alpha returns (`vec4<f32>(0.0)` under `src-alpha / one-minus-src-alpha` with `depthWriteEnabled: false`), preserving zero `pow()`, zero derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.
3. **Read-Only Depth Coalescing, Async Fallback, Options & `shader-f16` Lifecycle (`pass.ts`):**
   - Added `.catch(() => device.createRenderPipeline(pipelineDesc))` fallback on `createRenderPipelineAsync`.
   - Updated coalescing check to `Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` before requiring standalone `colorView`/`depthView`/`encoder.beginRenderPass`.
   - Exported `GEOTHERMAL_PLUMES_HDR_CAP`, `GEOTHERMAL_PLUMES_PASS_ORDER`, `GEOTHERMAL_PLUMES_SHADER_F16_WGSL`, `deviceHasShaderF16`, `GeothermalPlumesPassOptions` (`enabled?`, `reducedMotion?`, `drawDistanceM?`, `groundSampler?`), typed named + default `createGeothermalPlumesPass(opts?)` (`RenderPassFactory`-checked), and `enabled`/`reducedMotion`/`drawDistanceM`/`usingF16` getters & `lastUsedF16` telemetry (committed after both `#destroyed || token !== #initToken` async init guards and reset cleanly in `destroy()` & at top of `encode()`).
4. **Unit & Real-GPU Browser Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Removed stale `vi.stubGlobal('GPUShaderStage' / 'GPUBufferUsage')` stubs from `pass.test.ts`; added tests pinning comment-stripped WGSL invariants on both `f32` and `shader-f16` shaders (including zero `discard;`), defaulted Option B `3L+3W` + seam margin + multi-tile `isGeothermalPosInOneillWindow` + full-circumference puff exclusion, coalescing with `hasReadOnlyDepth: true` and omitted standalone views, async pipeline `.catch` fallback, options/`usingF16`/`lastUsedF16`/`destroy()` reset, and standalone `rp.end()` throw cleanup.
   - Updated `pass.browser.test.ts` to use shared `isSoftwareWebGpuAdapter(adapter)`, verify `usingF16`/`lastUsedF16` + `destroy()` reset, and render defaulted Option B (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`) on real WebGPU.

## Verification & Measurements

- **Biome check (`packages/render/src/geothermal-plumes/`):** `0` issues (`4` files checked).
- **TypeScript (`tsc -p packages/render/tsconfig.json --noEmit`):** `0` errors.
- **Repo invariants (`node tools/check/src/cli.ts`):** all `17` checks passed.
- **Node unit tests (`vitest run --project node src/geothermal-plumes/pass.test.ts`):** `6/6 PASS` (`0` global WebGPU enum stubs).
  - CPU pack (`measureBudget`): `ms=0.0521`, `normalised=0.0521 ms` (`factor=1.00`, real budget `< 0.25 ms`, CI 10x cap `2.5 ms`).
- **Real Apple Metal 3 WebGPU (`vitest run --project chromium-isolated src/geothermal-plumes/pass.browser.test.ts`):** `3/3 PASS`, `0` WebGPU validation errors, `f32` & `shader-f16` compile clean.
  - `gpu.geothermal-plumes` `1080p high` (`f16=true, sw=false, drawn=35, calls=1, n=16`): **`p50 = 0.1013 ms`**, **`p95 = 0.1031 ms`** (hardware 10x cap `0.8 ms`, SwiftShader cap `25 ms`).
