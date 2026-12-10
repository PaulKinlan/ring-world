# 2026-12-10 — M3 Deep-Ocean Whale Flukes & Blow Spouts Polish (`?flags=ocean-spouts`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)  
**Branch:** `antigravity/feat-render-ocean-spouts-polish`  
**Scope:** Strictly `packages/render/src/ocean-spouts/**` plus this session log.

## Summary of Changes

1. **Defaulted O'Neill Option B (`3L+3W`) Normalization, Multi-Tile Helper & Cache Invalidation (`placement.ts`):**
   - Added `OCEAN_SPOUTS_HDR_CAP = 1.45`, `oceanSpoutsOneillBandPairCount(ring)` (via shared `windowBandPairCount(ring)`, normalizing even `6`, odd `3`, and defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` with omitted/non-finite `bands` -> `3` pairs; Option A `bands <= 1` & open rings -> `0`), and multi-tile `isSpoutPosInOneillWindow(ring, pos)` (`absS(pos)` across `ts0 * TILE_BASE_M + s`).
   - Wired `oceanSpoutsOneillBandPairCount(ring)` into `isSpoutInOneillWindow` and the per-cell cache key inside `packOceanSpoutsInto` so switching Option A -> defaulted Option B invalidates cached deep-ocean pods immediately.
2. **Hue-Preserving `NaN`-Safe HDR Cap, Safe `sunDir` Normalization & `shader-f16` Pre-Cast Clamps (`ocean-spouts.wgsl`):**
   - Added `const OS_HDR_CAP: f32 = 1.45;` and `fn clampOceanSpoutHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32>` (zeroing `NaN`/negative channels and scaling hue-preservingly when `max(r, g, b) > cap`), fed via `osParams.timing.w = OCEAN_SPOUTS_HDR_CAP` and routed through both premultiplied fragment exits (surface splash ring & upright blow-spout + fluke).
   - Guarded `sunDir` normalization against zero-length vectors and clamped all vertex `f16` varying outputs (`uv` in `[-1, 1]`, `traits` in `[0, 1]`, `optics` in `[0..4, -2..2, 0..4]`) and fragment `lightLevel` / `sunTint` (`[0, 64]`) before `osf16`/`osvec*` casts, preserving zero `discard;` (Early-Z), zero `pow()`, zero derivatives, and ordered numeric `smoothstep(lo < hi)`.
3. **Zero Wasted GPU Writes, Read-Only Depth Coalescing, Async Fallback & `shader-f16` Lifecycle (`pass.ts`):**
   - Moved coalesced & standalone target/encoder checks (`Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))`) ahead of `writeBuffer` so incomplete standalone contexts perform `0` wasted GPU uploads and coalesced read-only-depth frames require no standalone views.
   - Added `.catch(() => device.createRenderPipeline(pipelineDesc))` sync fallback on `createRenderPipelineAsync`, exported `OCEAN_SPOUTS_HDR_CAP`, `OCEAN_SPOUTS_PASS_ORDER`, `OCEAN_SPOUTS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `OceanSpoutsPassOptions` (`enabled?`, `reducedMotion?`, `heightSampler?`), typed named + default `createOceanSpoutsPass(opts?)` (`RenderPassFactory`-checked), `enabled`/`reducedMotion`/`usingF16` getters & `lastUsedF16` telemetry (committed after both async init guards and reset cleanly in `destroy()` & at top of `encode()`), and `const ring = this.#ring ?? ctx?.ring ?? null`.
4. **Unit & Real-GPU Browser Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added comment-stripped WGSL invariant checks on both `f32` and `shader-f16` shaders, defaulted Option B `3L+3W` + multi-tile `isSpoutPosInOneillWindow` + cache invalidation tests, zero-`writeBuffer` standalone guard, read-only depth coalescing without standalone views, async pipeline `.catch` fallback, and options/`usingF16`/`lastUsedF16`/`destroy()` reset tests.
   - Updated `pass.browser.test.ts` to use shared `isSoftwareWebGpuAdapter(adapter)`, verify `usingF16`/`lastUsedF16` + `destroy()` reset, and verify defaulted Option B (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`) `0`-draw/`0`-px glass window skip on real WebGPU.

## Verification & Measurements

- **Biome check (`packages/render/src/ocean-spouts/`):** `0` issues (`4` files checked).
- **TypeScript (`tsc -p packages/render/tsconfig.json --noEmit`):** `0` errors.
- **Repo invariants (`node tools/check/src/cli.ts`):** all `17` checks passed.
- **Node unit tests (`vitest run --project node src/ocean-spouts/pass.test.ts`):** `6/6 PASS`.
  - CPU warm pack (`measureBudget`): `ms=0.0187`, `normalised=0.0187 ms` (`factor=1.00`, real budget `< 0.25 ms`, CI 10x cap `2.5 ms`).
- **Real Apple Metal 3 WebGPU (`vitest run --project chromium-isolated src/ocean-spouts/pass.browser.test.ts`):** `3/3 PASS`, `0` WebGPU validation errors, `f32` & `shader-f16` compile clean.
  - `gpu.ocean-spouts` `1080p high` (`f16=true, sw=false, pods=14, drawn=28, calls=1, n=16`): **`p50 = 0.1237 ms`**, **`p95 = 0.1270 ms`** (hardware 10x cap `0.5 ms`, SwiftShader cap `25 ms`).
