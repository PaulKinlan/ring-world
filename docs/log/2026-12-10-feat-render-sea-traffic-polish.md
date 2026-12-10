# 2026-12-10 — M3 Coastal Sea Traffic & Kelvin Wakes Polish (`?flags=sea-traffic`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)  
**Branch:** `antigravity/feat-render-sea-traffic-polish`  
**Scope:** Strictly `packages/render/src/sea-traffic/**` plus this session log.

## Summary of Changes

1. **Defaulted O'Neill Option B (`3L+3W`) Normalization, Seam Margin & Multi-Tile Window Exclusion (`placement.ts`):**
   - Added `SEA_TRAFFIC_HDR_CAP = 2.6` and `seaTrafficOneillBandPairCount(ring)` (via shared `windowBandPairCount(ring)`), normalizing explicit even `bands` (`6`), odd `bands` (`3`), and defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted/non-finite `bands`) to `3` land+window band pairs while keeping Option A (`bands <= 1`) and open rings at `0`.
   - Exported `isSeaTrafficInOneillWindow(ring, worldS, marginM = 55)` and multi-tile `isSeaTrafficPosInOneillWindow(ring, pos, marginM = 55)` resolving `absS(pos)` across `ts0 * TILE_BASE_M + s`, fixing the defaulted Option B seam-margin bypass (`120 m` route center / `24 m` vessel margin) inside `packSeaTrafficInto`.
2. **Hue-Preserving `NaN`-Safe HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`sea-traffic.wgsl`):**
   - Added `const ST_HDR_CAP: f32 = 2.6;` and `fn clampSeaTrafficHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32>` (zeroing `NaN`/negative channels and scaling hue-preservingly when `max(r, g, b) > cap`), wired at the single `fsSeaVessel` exit with `stParams.config.w = SEA_TRAFFIC_HDR_CAP`.
   - Added explicit finite pre-cast clamps before all `stf16`/`stvec3` casts (`worldNormal` in `[-1, 1]`, `albedo` & `lanternGlow` in `[0, 64]`, `matCode`/`auxMask`/`speedNorm`/`seedPhase` in `[0, 1]`), preserving zero scale shrinking, zero `pow()`, zero derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.
3. **Safe Numeric WebGPU Bitflags, Options & `shader-f16` Lifecycle (`pass.ts`):**
   - Replaced all bare `GPUShaderStage.*` / `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags so Node tests run with zero global WebGPU enum stubs.
   - Added `createRenderPipelineAsync(...).catch(() => device.createRenderPipeline(...))` fallback, exported `SEA_TRAFFIC_HDR_CAP`, `SEA_TRAFFIC_PASS_ORDER`, `SEA_TRAFFIC_SHADER_F16_WGSL`, `deviceHasShaderF16`, `SeaTrafficPassOptions` (`enabled?`, `reducedMotion?`, `drawDistanceM?`, `groundSampler?`), and typed named + default `createSeaTrafficPass(opts?)` (`RenderPassFactory`-checked).
   - Added `enabled`, `reducedMotion`, `drawDistanceM`, `usingF16` getters & `lastUsedF16` telemetry (committed after both `#destroyed || token !== #initToken` async init guards and reset cleanly in `destroy()` & at top of `encode()`), relaxed coalesced guard so coalesced draws do not require standalone `colorView`/`depthView`/`encoder.beginRenderPass`, and resolved `const ring = this.#ring ?? ctx?.ring ?? null`.
4. **Unit & Real-GPU Browser Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Removed all `vi.stubGlobal('GPUShaderStage' / 'GPUBufferUsage')` stubs from `pass.test.ts`; added tests pinning comment-stripped WGSL invariants on both `f32` and `shader-f16` shaders, defaulted Option B `3L+3W` + seam margin + multi-tile `isSeaTrafficPosInOneillWindow` + full-circumference exclusion, options/`usingF16`/`lastUsedF16`/`destroy()` reset, async pipeline sync fallback, and standalone `rp.end()` throw cleanup.
   - Updated `pass.browser.test.ts` to use shared `isSoftwareWebGpuAdapter(adapter)`, verify `usingF16` / `lastUsedF16` + `destroy()` reset, and render defaulted Option B (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`) on real WebGPU.

## Verification & Measurements

- **Biome check (`packages/render/src/sea-traffic/`):** `0` issues (`5` files checked).
- **TypeScript (`tsc -p packages/render/tsconfig.json --noEmit`):** `0` errors.
- **Repo invariants (`node tools/check/src/cli.ts`):** all `17` checks passed.
- **Node unit tests (`vitest run --project node src/sea-traffic/pass.test.ts`):** `8/8 PASS` (`0` global WebGPU enum stubs).
  - CPU pack (`measureBudget`): `ms=0.0538`, `normalised=0.0389 ms` (`factor=1.38`, real budget `< 0.25 ms`, CI 10x cap `2.5 ms`).
- **Real Apple Metal 3 WebGPU (`vitest run --project chromium-isolated src/sea-traffic/pass.browser.test.ts`):** `3/3 PASS`, `0` WebGPU validation errors, `f32` & `shader-f16` compile clean.
  - `gpu.sea-traffic` `1080p high` (`f16=true, sw=false, drawn=16, calls=1, n=16`): **`p50 = 0.1020 ms`**, **`p95 = 0.1025 ms`** (hardware cap `1.0 ms`, SwiftShader cap `25 ms`).
