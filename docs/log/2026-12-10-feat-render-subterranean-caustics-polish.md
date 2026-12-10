# 2026-12-10 — Subterranean & Caustics Render Polish (`underground-caves`, `starwell-beams`, `water-caustics`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-subterranean-caustics-polish`
- **Scope (`12` files):**
  - `packages/render/src/underground-caves/{underground-caves.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/starwell-beams/{beams.wgsl,beams.ts,pass.ts,pass.test.ts}`
  - `packages/render/src/water-caustics/{water-caustics.wgsl,placement.ts,pass.ts,pass.test.ts}`
  - `docs/log/2026-12-10-feat-render-subterranean-caustics-polish.md`

## What Changed

1. **`packages/render/src/underground-caves/`:**
   - Replaced bare WebGPU globals (`GPUShaderStage`, `GPUBufferUsage`) with numeric WebGPU spec bitflags so headless Node tests never depend on DOM globals.
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback (while keeping `paramsBuffer` rollback on `createPipelineLayout`/pipeline errors & stale preemption).
   - Guarded `typeof ctx.encoder.beginRenderPass !== 'function'` strictly before packing/`writeBuffer`, upgraded both `applySharedColorViewport` calls to 5-arg `(enc, targetW, targetH, ctx.width, ctx.height)`, wrapped `safeTimeS` via `floorMod(rawTimeS, 3600)` (frozen at `0` under `reducedMotion`), normalized extreme `ts0` fallback via `floorMod`, and added bit-exact `Uint32Array` `#paramsBuffer` upload dedup (`lastUploadedBytes` `144 -> 0` steady state).
   - Hardened `underground-caves.wgsl` with offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` VS culls, Metal-3 ordered finite hue-preserving `clampUndergroundCaveHdr` (`UC_HDR_CAP = 2.4`), pre-`f16` `ucSafeF16Vec3`, and ordered `centerClip.w`/`clip`/`r2`/`sceneDepth` guards.

2. **`packages/render/src/starwell-beams/`:**
   - Exported overflow-safe `wrapStarwellAbsS(pos, circ)`, `safeStarwellDeltaS(from, to, circ)` (`TILE_BASE_M`, exact at `ts0 = 5 * 2 ** 1018`), and `starwellOneillBandPairCount(ring)` (trimmed lowercase defaulted `'oneill-banded-v1' -> 3`, preserving explicit `bands: 0`) wired into `isStarwellBeamInOneillWindow` & `packStarwellBeamsInto`; wrapped `safeTime` via `floorMod(..., 3600)` (`-0 -> 0`).
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback, moved standalone `colorView`/`encoder`/`beginRenderPass` validation strictly before packing/`writeBuffer` (enabling coalesced draws without standalone targets/encoder), and added bit-exact `Uint32Array` upload dedup on both `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady state).
   - Hardened `beams.wgsl` with offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` VS culls, Metal-3 ordered finite hue-preserving `clampStarwellHdr` (`SW_HDR_CAP / max(peak, 1e-6)`), `swSafeF16Vec3`, and ordered `axisLen2`/`midLen2`/`sideLen2`/`fallbackLen2`/`clip`/`u2`/`sceneDepth` guards.

3. **`packages/render/src/water-caustics/`:**
   - Exported overflow-safe `wrapWaterCausticsAbsS(pos, circ)` (replacing raw `absS(view)` which overflowed at extreme `ts0`), `waterCausticsOneillBandPairCount(ring)` (trimmed lowercase defaulted `'oneill-banded-v1' -> 3`, preserving explicit `bands: 0`), trimmed lowercase `'wrecked'` ring skip, and negative-safe `floorMod(safeTime, 3600)` animation phase wrap.
   - Exported `WATER_CAUSTICS_SHADER_F16_WGSL` and `usingF16` alias getter; added `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback + post-`createBuffer` abort guard; moved standalone `colorView`/`depthView`/`encoder`/`beginRenderPass` validation strictly before packing/`writeBuffer` (enabling coalesced draws without standalone targets); added bit-exact `Uint32Array` upload dedup on both `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady state).
   - Hardened `water-caustics.wgsl` with Metal-3 ordered finite hue-preserving `clampWaterCausticsHdr`, pre-`f16` `wcSafeF16`/`wcSafeF16Vec3`, ordered VS `clipPos` cull `vec4<f32>(2.0, 2.0, 0.0, 1.0)`, and ordered `r2` guard.

## Verification

- `./node_modules/.bin/biome check packages/render/src/underground-caves/ packages/render/src/starwell-beams/ packages/render/src/water-caustics/`: **17 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/underground-caves/ src/starwell-beams/ src/water-caustics/ src/frame/passes.test.ts`): **6/6 files, 27/27 PASS**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/underground-caves/pass.browser.test.ts src/starwell-beams/pass.browser.test.ts src/water-caustics/pass.browser.test.ts`): **3/3 files PASS (`f16=true`, `software=false`, `0` GPU validation errors)**
- `pnpm --filter @arcward/web build`: **PASS**
