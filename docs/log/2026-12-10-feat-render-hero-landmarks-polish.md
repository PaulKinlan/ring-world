# 2026-12-10 — Hero Landmarks Render Pass Polish (`?flags=hero-landmarks`, order `234`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-hero-landmarks-polish`
- **Scope (`6` files):** strictly `packages/render/src/hero-landmarks/{landmarks.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`.

## Summary of Changes

1. **Finite Hue-Preserving HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`landmarks.wgsl`, `pass.ts`):**
   - Added `HERO_LANDMARKS_HDR_CAP = 8.0` and `NaN`-safe hue-preserving `clampLandmarkHdr` at the single `fsHeroLandmark` exit so low-roughness Builder alloy specular + bright sun + emissive beacons remain bounded and finite.
   - Clamped `inst.stoneCol.rgb` and `preBeacon` to `[0, 64]` before casting to `hlvec3` (`f16`) in `vsHeroLandmark`.
   - Exported `HERO_LANDMARKS_SHADER_F16_WGSL` and `HERO_LANDMARKS_HDR_CAP`, added race-free `usingF16` (committed strictly after both `#destroyed || token !== this.#initToken` guards and reset in `destroy()`), `reducedMotion` getter, `HeroLandmarksPassOptions`, and named `createHeroLandmarksPass(options?)`.
2. **O'Neill Option B Defaulted `oneill-banded-v1` Glass-Bay Exclusion (`placement.ts`):**
   - Fixed `resolveOneillBandPairs(ring)` to normalize omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` to `3` pairs (Option B `3L+3W`), while keeping Option A (`bands: 1`) and open rings at `0`.
   - Hardened `isOneillWindowStrip` upper seam boundary (`phase > 1 - phasePad`) and exported multi-tile wrap-safe `isHeroLandmarkPosInOneillWindow(ring, pos, marginM = 32)` using `pos.ts0 * TILE_BASE_M + pos.s`.
3. **Unified 5-Arg `applySharedColorViewport` on Standalone & Coalesced Paths + Safe Bitflags (`pass.ts`):**
   - Applied unified 5-arg `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on BOTH coalesced and standalone render passes (fixing standalone HiFi-TAA dynamic-resolution sub-rect rendering whenever `prepassRan === true`), preserving nested `try { pass?.end(); } finally { ... }` view cleanup.
   - Replaced bare `GPUShaderStage.*` and `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags.

## Verification

- `./node_modules/.bin/biome check packages/render/src/hero-landmarks/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/hero-landmarks/` + `src/frame/passes.test.ts`): **2/2 files, 9/9 PASS (`1.86 s`, CPU pack `0.0922 ms`, `factor = 1.00`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/hero-landmarks/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`560 ms`, `0` GPU validation errors, `1080p high` `f16=true`, `sw=false`, `drawn=17`, `calls=3`, `p50=0.1154 ms`, `p95=0.1252 ms`)**
