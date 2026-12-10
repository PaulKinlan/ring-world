# 2026-12-10 — M3 Forest Canopy Mist (`?flags=canopy-mist`) Render Pass Polish

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-canopy-mist-polish`
- **Scope:** Strictly `packages/render/src/canopy-mist/{placement.ts,canopy-mist.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other pass, or `pnpm-lock.yaml`.

## What Changed

1. **Standalone 5-arg `applySharedColorViewport` & encoder fast-skip ordering (`pass.ts`, `pass.test.ts`):**
   - Fixed missing 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone render-pass path inside nested `try/finally` (fixing HiFi-TAA dynamic-resolution sub-rect rendering).
   - Moved `!canCoalesce && typeof ctx.encoder?.beginRenderPass !== 'function'` validation ahead of `device.queue.writeBuffer` and `createBindGroup` so invalid standalone encoders fast-skip with zero wasted GPU writes.
   - Pinned nested `try/finally` view cleanup (`#colorAttachment.view` and `#depthAttachment.view` cleared even when `rp.end()` throws).
2. **Defaulted O'Neill Option B (`3L+3W`) multi-tile `absS(pos)` window safety (`placement.ts`):**
   - Added `canopyMistOneillBandPairCount(ring)` normalizing even `bands: 6 -> 3`, odd `bands: 3 -> 3`, and omitted/non-finite `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3` pairs (while keeping Option A `bands: 1` and open rings at `0`), and multi-tile `isCanopyMistPosInOneillWindow(ring, pos, halfWidthM)` using `absS(pos)`.
   - Wired `canopyMistOneillBandPairCount` into `isCanopyMistInOneillWindow` and `CanopyMistCellCache.bandPairs` so switching between Option A and defaulted Option B invalidates the cell cache and excludes glass window bays cleanly.
3. **Hue-preserving finite HDR cap & `f16` pre-cast safety (`canopy-mist.wgsl`, `placement.ts`, `pass.ts`):**
   - Added `CANOPY_MIST_HDR_CAP = 2.4` (`CM_HDR_CAP`) and `cmClampHdr(rgb)` with `[0.0, 64.0]` pre-cast clamp before `cmf16`/`cmvec3`, plus `[0, 64]` pre-cast clamps on vertex varying channels (`density * distFade`, `mie`, `phase01`, `curlFreq`).
   - Kept `cylinderCamRelPos`, algebraic `hgCanopyScatter` (zero `pow()`), radial/vertical envelopes, and wave harmonics strictly `f32`, applying `cmClampHdr` + bounded `cmf16` premultiplied alpha at the single `fs()` exit.
   - Exported `CANOPY_MIST_SHADER_F16_WGSL`, `deviceHasShaderF16`, and race-free `usingF16` + `lastUsedF16` telemetry (committing `#device` & `#usedF16` strictly after `token === this.#initToken` and resetting both in `destroy()`).

## Measurements & Verification

- `./node_modules/.bin/biome check packages/render/src/canopy-mist/`: 4 files, 0 issues
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/render` Node Vitest (`src/canopy-mist/pass.test.ts`): `6/6 PASS` (`CPU warm pack = 0.0205 ms`, `factor = 1.00`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/canopy-mist/pass.browser.test.ts`): `2/2 PASS` (`182 ms`, `0` GPU validation errors, `1080p high` GPU timestamps `p50 = 0.0656 ms`, `p95 = 0.0907 ms`, `48` wisps, `f16 = true`, `sw = false`, exact `0`-px `reducedMotion` freeze across `+60 s`, explicit + defaulted Option B glass skip `0 px` + land draw).
