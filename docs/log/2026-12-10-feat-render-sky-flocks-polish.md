# 2026-12-10 — M3 Soaring Sky Flocks Polish (`?flags=sky-flocks`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)  
**Branch:** `antigravity/feat-render-sky-flocks-polish`  
**Scope:** Strictly `packages/render/src/sky-flocks/**` plus this session log.

## Summary of Changes

1. **Defaulted O'Neill Option B (`3L+3W`) Normalization, Orbit Seam Exclusion & Multi-Tile Helper (`placement.ts`):**
   - Added `SKY_FLOCKS_HDR_CAP = 2.2`, `skyFlocksOneillBandPairCount(ring)` (via shared `windowBandPairCount(ring)`, normalizing even `6`, odd `3`, and defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` with omitted/non-finite `bands` -> `3` pairs; Option A `bands <= 1` & open rings -> `0`), `isSkyFlockInOneillWindow(ring, worldS, marginM = 0)`, and multi-tile `isSkyFlockPosInOneillWindow(ring, pos, marginM = 0)` (`absS(pos)` across `ts0 * TILE_BASE_M + s`).
   - Wired window + seam-margin exclusion into both flock centers (`48 m` margin) and individual orbiting birds (`12 m` margin) inside `packSkyFlocksInto` so no bird thermals over Option B glass skylight bays even on defaulted `oneill-banded-v1` rings.
2. **Hue-Preserving `NaN`-Safe HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`sky-flocks.wgsl`):**
   - Added `const SF_HDR_CAP: f32 = 2.2;` and `fn clampSkyFlockHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32>` (zeroing `NaN`/negative channels and scaling hue-preservingly when `max(r, g, b) > cap`), wired with `sfParams.config.w = SKY_FLOCKS_HDR_CAP` and `[0, 64]` pre-cast clamp before `sfvec3(color)` packing while preserving zero `pow()`, zero derivatives, ordered numeric `smoothstep(lo < hi)`, and dual opaque Early-Z + dither pipelines.
3. **Read-Only Depth Coalescing Fix, Safe Numeric WebGPU Bitflags, Options & `shader-f16` Lifecycle (`pass.ts`):**
   - Fixed a real WebGPU validation bug in `encode()`: `sky-flocks` uses `depthWriteEnabled: true`, so `coalesced` now requires `shared.hasReadOnlyDepth !== true` (falling back cleanly to standalone when `sharedColorPass` has read-only depth), and added `!ctx?.view` guard for null/partial `FrameContext` safety.
   - Replaced all bare `GPUShaderStage.VERTEX` / `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags so Node tests require zero global WebGPU enum stubs.
   - Exported `SKY_FLOCKS_HDR_CAP`, `SKY_FLOCKS_PASS_ORDER`, `SKY_FLOCKS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `SkyFlocksPassOptions` (`enabled?`, `reducedMotion?`, `drawDistanceM?`, `groundSampler?`), typed named + default `createSkyFlocksPass(opts?)` (`RenderPassFactory`-checked), `enabled`/`reducedMotion`/`drawDistanceM`/`usingF16` getters & `lastUsedF16` telemetry (committed after both `#destroyed || token !== #initToken` async init guards and reset cleanly in `destroy()` & at top of `encode()`), and `const ring = this.#ring ?? ctx?.ring ?? null`.
4. **Unit & Real-GPU Browser Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Removed all `vi.stubGlobal('GPUShaderStage' / 'GPUBufferUsage')` stubs from `pass.test.ts`; added tests pinning comment-stripped WGSL invariants on both `f32` and `shader-f16` shaders, defaulted Option B `3L+3W` + seam margin + multi-tile `isSkyFlockPosInOneillWindow` + full-circumference bird exclusion, `hasReadOnlyDepth: true` standalone fallback, empty-ctx guard, options/`usingF16`/`lastUsedF16`/`destroy()` reset, and standalone `rp.end()` throw cleanup.
   - Updated `pass.browser.test.ts` to use shared `isSoftwareWebGpuAdapter(adapter)`, verify `usingF16`/`lastUsedF16` + `destroy()` reset, and render defaulted Option B (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`) on real WebGPU.

## Verification & Measurements

- **Biome check (`packages/render/src/sky-flocks/`):** `0` issues (`5` files checked).
- **TypeScript (`tsc -p packages/render/tsconfig.json --noEmit`):** `0` errors.
- **Repo invariants (`node tools/check/src/cli.ts`):** all `17` checks passed.
- **Node unit tests (`vitest run --project node src/sky-flocks/pass.test.ts`):** `7/7 PASS` (`0` global WebGPU enum stubs).
  - CPU pack (`measureBudget`): `ms=0.0790`, `normalised=0.0790 ms` (`factor=1.00`, real budget `< 0.25 ms`, CI 10x cap `2.5 ms`).
- **Real Apple Metal 3 WebGPU (`vitest run --project chromium-isolated src/sky-flocks/pass.browser.test.ts`):** `3/3 PASS`, `0` WebGPU validation errors, `f32` & `shader-f16` compile clean.
  - `gpu.sky-flocks` `1080p high` (`f16=true, sw=false, drawn=57, calls=1, n=16`): **`p50 = 0.0975 ms`**, **`p95 = 0.0988 ms`** (real budget `< 0.10 ms`, hardware 10x cap `1.0 ms`, SwiftShader cap `25 ms`).
