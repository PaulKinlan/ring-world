# 2026-12-10 — M3 Sky Trails (`?flags=sky-trails`) Render Pass Polish

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-sky-trails-polish`
- **Scope:** Strictly `packages/render/src/sky-trails/{trails.ts,trails.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`.

## What Changed

1. **Hardware `shader-f16` + `f32` fallback (`pass.ts`, `trails.wgsl`):**
   - Added `deviceHasShaderF16`, `buildSkyTrailsShaderWgsl(useF16)`, `SKY_TRAILS_SHADER_WGSL`, and `SKY_TRAILS_SHADER_F16_WGSL`.
   - Kept all vertex cylindrical geometry (`cylinderCamRelPos`, `safeNorm3`, `viewProj`) and `!ST_HW_DEPTH` reversed-Z depth reads strictly `f32`; routed HDR clamping, trail color shading, and final additive emission through `stf16` / `stvec3` (`f16` when supported, `f32` fallback otherwise).
   - Added `usingF16` and `lastUsedF16` telemetry on `SkyTrailsPass`, resetting both cleanly in `destroy()`.
2. **Shared sunlight Mie forward-scatter & hue-preserving HDR cap (`trails.wgsl`, `trails.ts`):**
   - Coupled high-altitude contrails & glider vapor arcs to shared `frame.sunDir` and `frame.sunColor` with polynomial Mie forward-scatter (zero `pow()`, bounded at solar opposition, preserving twilight/starlit visibility when `sunVisible == 0`).
   - Added `SKY_TRAILS_HDR_CAP = 2.4` (`ST_HDR_CAP`) and `stClampHdr` with `[0.0, 64.0]` pre-cast clamp so `f16` arithmetic stays finite and hue-preserving under extreme radiance.
   - Verified zero `pow()`, zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:` WGSL field names, and strictly ordered numeric `smoothstep(lo < hi)`.
3. **Exact `0`-byte `reducedMotion` freeze (`trails.ts`, `pass.ts`):**
   - Froze `effectiveTime = reducedMotion ? 0 : safeTime` in `packSkyTrailsInto` (`uniforms[1]` and `uniforms[8]` both freeze to `0`), guaranteeing bit-identical uniforms and `0`-byte pixel diffs across arbitrary time jumps (`+40 s`).
   - Added `SkyTrailsPassOptions` (`active?`, `reducedMotion?`) to `SkyTrailsPass` and `createSkyTrailsPass`.
4. **O'Neill Option B (`3L+3W`) multi-tile `absS(pos)` glass-bay honesty (`trails.ts`):**
   - Added `skyTrailsOneillBandPairCount` (normalizing even `bands: 6`, odd `bands: 3`, and omitted/defaulted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` to `3` pairs, while returning `0` on Option A `bands: 1` and open rings) and `isSkyTrailOnOneillWindow` using `absS(pos)` + `floorMod`.
   - Skips per-node trails over Option B glass window bays in `packSkyTrailsInto`, reporting `reason: 'oneill-window'` when all in-range nodes are over window bays.
5. **5-arg `applySharedColorViewport` & exception-safe nested `try/finally` (`pass.ts`, `pass.test.ts`):**
   - Preserved unified 5-arg `applySharedColorViewport` on both coalesced (depthless & `ro-depth` `ST_HW_DEPTH: 1`) and standalone passes inside nested `try/finally`, adding a Node test verifying `#colorAttachment.view` is cleared even when `rp.end()` throws.

## Measurements & Verification

- `./node_modules/.bin/biome check packages/render/src/sky-trails/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/render` Node Vitest (`src/sky-trails/pass.test.ts`): `9/9 PASS`
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sky-trails/pass.browser.test.ts`): `1/1 PASS` (`398 ms`, `0` GPU validation errors, exact `0`-byte `reducedMotion` freeze across `+40 s`, O'Neill Option B glass skip + land draw, reversed-Z occlusion, depthless coalescing, `warm frame CPU = 0.105 ms`, `f16 = true`, `sw = false`).
