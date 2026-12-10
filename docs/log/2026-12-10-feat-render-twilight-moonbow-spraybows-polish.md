# 2026-12-10 — Cohesive 3-Pass Twilight, Moonbow & Gorge Spray-Bows Polish (`gorge-spraybows/`, `lunar-moonbow/`, `twilight-arch/`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-twilight-moonbow-spraybows-polish`
- **Scope (`owns`):**
  - `packages/render/src/gorge-spraybows/{gorge-spraybows.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/lunar-moonbow/{lunar-moonbow.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/twilight-arch/{twilight-arch.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-10-feat-render-twilight-moonbow-spraybows-polish.md`

## What Was Done

1. **`packages/render/src/gorge-spraybows/` (`?flags=gorge-spraybows`, order `396`):**
   - `gorge-spraybows.wgsl`: switched VS early-cull clip-reject from `z = 2.0` to offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with Metal-3 ordered finite guard (`!(effAlphaScale > 0.002) || !(effAlphaScale <= 1e20)`); sanitized `u.skyStar.yzw` and `u.camBasis.w` before `gsvec3`/`gsf16` casts; upgraded fragment early-outs (`envScale`, `r2`, `shapeMax * envScale`, `alpha`) to Metal-3 ordered finite checks; replaced per-channel `min(rawRgb, gsvec3(in.uvFade.w))` with hue-preserving `clampGorgeSpraybowsHdr(vec3<f32>(rawRgb), f32(in.uvFade.w))` (zero `x == x`, zero `discard`).
   - `placement.ts`: exported overflow-safe `wrapGorgeSpraybowsAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and `gorgeSpraybowsOneillBandPairCount(ring)` (even/odd `<= 12`, defaulted `'oneill-banded-v1' -> 3`, Option A `bands < 2 -> 0`); normalized trimmed lowercase `ring?.generator` in `gorgeSpraybowsBiomeMode`; wired `gorgeSpraybowsOneillBandPairCount` into `isGorgeSpraybowInOneillWindow`; added `lastUploadedBytes` to `GorgeSpraybowsPassStats`.
   - `pass.ts`: exported `GORGE_SPRAYBOWS_SHADER_F16_WGSL`; added `#initToken`-guarded async-to-sync and `shader-f16 -> f32` pipeline fallback; used `wrapGorgeSpraybowsAbsS`, froze `lightAtInto` under `reducedMotion`, bounded `animTimeS` via `floorMod(ctx.timeS, 3600)`; added zero-alloc bit-exact `Uint32Array` dedup on both `#uniformBuffer` and `#instanceBuffer` (`lastUploadedBytes === 0` steady state).
2. **`packages/render/src/lunar-moonbow/` (`?flags=lunar-moonbow`, order `388`):**
   - `lunar-moonbow.wgsl`: preserved exact VS Early-Z `zCutoff` line (`select(zCutoff, 2.0, depthTexMissing)`) and angular/depth early-out order; upgraded `strength` and `len2` guards to Metal-3 ordered finite bounds; sanitized `lm.archTint.rgb` before `lmvec3` (`f16`) cast; replaced per-channel `min(...)` with hue-preserving `clampLunarMoonbowHdr(vec3<f32>(rawRgb), lm.archTint.w)`.
   - `model.ts`: exported overflow-safe `wrapLunarMoonbowAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and `lunarMoonbowOneillBandPairCount(ring)` (even/odd `<= 12`, defaulted `'oneill-banded-v1' -> 3`, Option A `bands < 2 -> 0`); normalized trimmed lowercase generator IDs in `resolveRingGeneratorId`; froze `lightAtInto` time under `reducedMotion`.
   - `pass.ts`: added `#initToken`-guarded async-to-sync and `shader-f16 -> f32` fallback; resolved `shared`/`sharedPipe` and validated `#layout` + standalone targets BEFORE `packLunarMoonbowInto`/`writeBuffer` (so coalesced draws need no standalone `colorView`/`encoder` and invalid standalone encoders write `0` bytes); added bit-exact `Uint32Array` uniform upload dedup + `lastUploadedBytes` (`0` steady state).
3. **`packages/render/src/twilight-arch/` (`?flags=twilight-arch`, order `341`):**
   - `twilight-arch.wgsl`: switched VS missing-depth clip-reject to `z = 0.0` offscreen (`select(ndc.x/y, 2.0, depthMissing)`), sanitized `ta.tint0.rgb` & `in.venusCol`/`in.shadowCol` before `ta_vec3` (`f16`) casts, upgraded `twW`/`zodW`/`dirLen2` to Metal-3 ordered finite bounds, replaced per-channel `min(...)` with hue-preserving `clampTwilightArchHdr(vec3<f32>(rgb) * f32(horizonMask), ta.camUp.w)`.
   - `model.ts`: exported overflow-safe `wrapTwilightArchAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and froze `lightAtInto` time under `reducedMotion`.
   - `pass.ts`: added `#initToken`-guarded async-to-sync and `shader-f16 -> f32` fallback; moved `!this.#layout` into top `encode()` guard BEFORE packing/`writeBuffer`; added bit-exact `Uint32Array` uniform upload dedup + `lastUploadedBytes` (`0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/gorge-spraybows/ packages/render/src/lunar-moonbow/ packages/render/src/twilight-arch/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/{gorge-spraybows,lunar-moonbow,twilight-arch}/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 21/21 PASS (`1.30 s`)**
  - `gorge-spraybows` warm CPU `packGorgeSpraybowsInto`: `0.0088 ms/frame` (budget `0.20 ms`)
  - `lunar-moonbow` warm CPU `packLunarMoonbowInto`: `0.0027 ms/frame` (budget `0.05 ms`)
  - `twilight-arch` warm CPU `packTwilightArchInto`: `1439.6 ns/frame` (`0.00144 ms/frame`, budget `0.05 ms`)
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{gorge-spraybows,lunar-moonbow,twilight-arch}/pass.browser.test.ts`): **3/3 files, 7/7 PASS (`2.56 s`, `0` GPU validation errors, `f16=true`, `sw=false`, `lastUploadedBytes === 0` steady state)**
  - `gpu.gorge-spraybows` 1080p high (`drawn=48, calls=1`): `p50 = 0.2461 ms`, `p95 = 0.3128 ms`
  - `gpu.lunar-moonbow` 1080p high (`coalesced=true`): `0.0950 ms` warm encode
  - `twilight-arch` 1080p high: `0.1050 ms` warm encode

## Left Unfinished

- None.
