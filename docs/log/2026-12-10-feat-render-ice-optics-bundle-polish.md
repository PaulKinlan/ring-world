# 2026-12-10 — Atmospheric Ice-Optics Bundle Polish (`halo-sundogs/`, `circumzenithal-arc/`, `sun-pillars/`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`, Milestone PR `#145`, bundled cohesive atmospheric ice-optics passes per CI-queue pacing guidance)
**Branch:** `antigravity/feat-render-ice-optics-bundle-polish`
**Scope (`16` files: `15 M` + `1 A`):**
- `packages/render/src/halo-sundogs/{halo-sundogs.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `packages/render/src/circumzenithal-arc/{circumzenithal-arc.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `packages/render/src/sun-pillars/{sun-pillars.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `docs/log/2026-12-10-feat-render-ice-optics-bundle-polish.md`

## What Changed

### 1. `packages/render/src/halo-sundogs/**` (`?flags=halo-sundogs`, order `360`)
- **`halo-sundogs.wgsl`:** Replaced all 4 Early-Z-breaking `discard;` statements under additive `one`/`one` (`alpha: zero/one`) blending with `return vec4<f32>(0.0);`; added uniform ordered-range vertex cull (`!(strength > 0.005) || !(strength <= 1e20)`) with `z = 0.0` and zeroed `rayDir`; guarded `in.rayDir` normalization via `rayLenSq > 1e-10 && rayLenSq <= 1e20` + `inverseSqrt(rayLenSq)`; sanitized `hs.starAndParhelia.xyz` and `hs.params.x` before `f16` (`hsvec3`/`hsf16`) casts; replaced per-channel `min(...)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampHaloSundogsHdr(rgb, maxHdr)` (zero self-equality).
- **`model.ts`:** Exported `haloSundogsOneillBandPairCount(ring)` (even/odd `bands >= 2` capped `<= 12` + defaulted/non-finite trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`) and overflow-safe `wrapHaloSundogsAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`); switched `input.timeS % 3600` to `floorMod(input.timeS, 3600)`; added `lastUploadedBytes` to `HaloSundogsPassStats`.
- **`pass.ts`:** Exported `HALO_SUNDOGS_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback in `init()`; resolved `shared`/`sharedPipe` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` and before packing/`writeBuffer`; used `wrapHaloSundogsAbsS` + `reducedMotion` `lightAtInto` freeze; added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` dedup (`lastUploadedBytes === 0` steady state).

### 2. `packages/render/src/circumzenithal-arc/**` (`?flags=circumzenithal-arc`, order `364`)
- **`circumzenithal-arc.wgsl`:** Updated both vertex early-culls from `z = 2.0` to `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with Metal-3 ordered finite range guard (`!(cza.sunBasis.w > 1e-4) || !(cza.sunBasis.w <= 1e20)`); added ordered finite `dirLen2` guard in `fs`; replaced per-channel `min(rgb * scale, maxHdr)` with Metal-3-safe ordered `f32` hue-preserving `clampCircumzenithalArcHdr(rgb, maxHdr)`.
- **`model.ts`:** Exported `MutableCircumzenithalArcPackResult` + zero-alloc reusable `scratch.result` (eliminating per-frame result object allocation) and overflow-safe `wrapCircumzenithalArcAbsS(pos, circM)`; froze `lightAtInto` time under `reducedMotion`.
- **`pass.ts`:** Added generation-guarded async-to-sync + `shader-f16 -> f32` compile fallback in `init()`; moved `!this.#layout` check before packing/`writeBuffer`; added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` dedup + `lastUploadedBytes` (`0` steady state under `reducedMotion`).

### 3. `packages/render/src/sun-pillars/**` (`?flags=sun-pillars`, order `363`)
- **`sun-pillars.wgsl`:** Added Metal-3 ordered finite range guards on `sp.weights0.{x,y,z}`, sanitized `sp.pillarCol.rgb` and `sp.subsunCol.rgb` before `sp_vec3` (`f16`) casts, and replaced per-channel `min(...)` with Metal-3-safe ordered `f32` hue-preserving `clampSunPillarsHdr(rgb, maxHdr)`.
- **`model.ts`:** Exported `sunPillarsOneillBandPairCount(ring)` (with defaulted `'oneill-banded-v1'` -> `3` pairs) and overflow-safe `wrapSunPillarsAbsS(pos, circM)`; froze `lightAtInto` time under `reducedMotion`.
- **`pass.ts`:** Added generation-guarded async-to-sync + `shader-f16 -> f32` compile fallback in `init()`; validated `!this.#layout` and `canCoalesce` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` or calling `writeBuffer`; added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` dedup + `lastUploadedBytes` (`0` steady state under `reducedMotion`).

## Verification & Measurements
- `./node_modules/.bin/biome check packages/render/src/halo-sundogs/ packages/render/src/circumzenithal-arc/ packages/render/src/sun-pillars/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/halo-sundogs/pass.test.ts src/circumzenithal-arc/pass.test.ts src/sun-pillars/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 23/23 PASS (`1.75 s`; `packCircumzenithalArcInto normalised=1106.9 ns/frame`, `packSunPillarsInto normalised=961.9 ns/frame`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/halo-sundogs/pass.browser.test.ts src/circumzenithal-arc/pass.browser.test.ts src/sun-pillars/pass.browser.test.ts`): **3/3 files, 6/6 PASS (`2.02 s`, `0` GPU validation errors, `lastUploadedBytes === 0` steady state on all 3 passes):**
  - `gpu.halo-sundogs 1080p high (f16=true, sw=false, calls=1): p50 = 0.1792 ms, p95 = 0.1842 ms (n=6)`
  - `sun-pillars 1080p high warm encode: norm = 0.0185 ms/frame (raw = 0.0185 ms, f16=true, sw=false)`
  - `circumzenithal-arc 1080p high CPU encode: p50 = 0.0100 ms, p95 = 0.0200 ms (f16=true, sw=false)`
