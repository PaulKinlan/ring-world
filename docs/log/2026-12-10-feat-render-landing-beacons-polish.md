# Session Log — M3/M6 Landing Beacons Render Pass Polish (`?flags=landing-beacons`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-landing-beacons-polish`
- **Scope:** `packages/render/src/landing-beacons/{beacons.ts,beacons.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`6` files total; zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Defaulted O'Neill Option B `3L+3W` Exclusion & `reducedMotion` Time Freeze (`beacons.ts`):**
   - Exported `LANDING_BEACONS_HDR_CAP = 2.0`, `landingBeaconsOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'` to `3` pairs; `0` on Option A `bands: 1` or open rings), and multi-tile wrap-safe `isLandingBeaconPosInOneillWindow(ring, pos)` (`absS(pos)` + `floorMod`, `0.015` seam margin).
   - Wired Option B glass skylight exclusion directly into both `evaluateLandingSlope` (returning `{ heightM: 0, slopeDeg: 90, state: 'steep' }` over glass skylights) and `packLandingBeaconsInto` (excluding beacons placed over glass bays).
   - Froze packed `outUniforms[3]` (`timeS`) to `0` whenever `reducedMotion === true` so static frames under `reducedMotion` produce bit-identical uniforms.

2. **NaN-Safe Hue-Preserving HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`beacons.wgsl`):**
   - Added `const LANDING_BEACON_HDR_CAP: f32 = 2.0;` and `NaN`-safe hue-preserving `clampBeaconHdr(rgb: vec3<f32>) -> vec3<f32>`.
   - Added explicit `[0, 64]` pre-cast clamps before `lb_vec3` and `lb_f` casts in `vs()` and routed the final `fs()` RGB output through `clampBeaconHdr(...)`, preserving zero `pow()`, zero derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.

3. **Options, `lastUsedF16` Mirror, `ctx.ring` Fallback & `0`-Byte `reducedMotion` Upload Deduplication (`pass.ts`):**
   - Exported `LANDING_BEACONS_HDR_CAP`, `LandingBeaconsPassOptions` (`{ active?: boolean; reducedMotion?: boolean }`), and named `createLandingBeaconsPass(options?)` alongside the `RenderPassFactory` default export.
   - Added `lastUsedF16` mirror alongside `usingF16` (committed after both `#initToken !== token` async guards and reset in `destroy()`), `ctx.ring ?? this.#ring` fallback, and zero-alloc uniform deduplication (`#lastUploadedUniforms` + `lastUploadedBytes`) so steady-state `reducedMotion` frames skip `device.queue.writeBuffer` (`0` bytes uploaded).

4. **Unit & Real Apple Metal 3 WebGPU Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit test covering `LANDING_BEACONS_HDR_CAP`, `clampBeaconHdr`, `[0, 64]` clamps, comment-stripped zero `pow()`/derivatives, defaulted Option B `oneill-banded-v1` (omitted, `NaN`, `6`, `3`, Option A `1`, open ring), multi-tile `TILE_BASE_M` wrap + seam margin, glass-bay slope rejection & pack exclusion, named options, `usingF16`/`lastUsedF16` reset, and `0`-byte `reducedMotion` upload deduplication.
   - Upgraded `pass.browser.test.ts` with `0` WebGPU validation error checks, `0`-byte/`0`-pixel-diff `reducedMotion` verification, defaulted Option B glass-bay `0`-draw/`0`-RGB skip, `f32` + `shader-f16` `getCompilationInfo()` zero-error checks, and an `isSoftwareWebGpuAdapter`-guarded `1080p high` (`16` beacons / `32` quads) Apple Metal 3 GPU timestamp benchmark.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/landing-beacons/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/landing-beacons/ src/frame/passes.test.ts`): **2/2 files, 6/6 PASS (`1.00 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/landing-beacons/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`332 ms`, `0` WebGPU validation errors)**
  - `gpu.landing-beacons 1080p high (f16=true, sw=false, beacons=16): p50 = 0.0270 ms, p95 = 0.0344 ms (n=6)` (real budget `< 0.15 ms`)
