# Session log — `RimAuroraPass` v2: O'Neill Shielding, `shader-f16`, Dual-Harmonic Folds & WCAG HDR Cap

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-rim-aurora`
- **Scope:** Strictly inside `packages/render/src/rim-aurora/**` + this log file (100% backward compatible with `apps/web/src/rim-aurora/render-bridge.ts`, `order = 340`, `?flags=rim-aurora`, zero edits to `packages/core`, `apps/web/`, other passes, or `pnpm-lock.yaml`).

## What changed

1. **O'Neill Cylinder & Wrecked Habitat 0-Draw Fast-Skip (`packages/render/src/rim-aurora/aurora.ts`):**
   - Added `isCappedCylinder(ring)` (`ends === 'caps'` — closed metallic hull shields interior from magnetospheric particles -> `'cylinder-shielded'`) and `ring.condition === 'wrecked'` (`'wrecked'`) fast-skip gates ahead of buffer packing so zero GPU draws and zero buffer uploads occur on closed O'Neill cylinders or wrecked rings.
   - Tightened vacuum density cutoff to `AURORA_MIN_DENSITY = 0.02` (`'vacuum'`) and exported `AURORA_MAX_HDR = 0.3`.
2. **`shader-f16` + `f32` Fallback & Upgraded Curtain Optics (`packages/render/src/rim-aurora/aurora.wgsl`, `pass.ts`):**
   - Added `buildRimAuroraShaderWgsl(useF16)` packing vertex-to-fragment varyings (`uv`, `intensity`, `foldGlow`) into `vec4<f16>` when `device.features?.has('shader-f16')` is supported, with clean `f32` fallback (`RIM_AURORA_SHADER_WGSL = buildRimAuroraShaderWgsl(false)`) and `lastUsedF16` observability on `RimAuroraPass`.
   - Upgraded `aurora.wgsl` with dual-harmonic sinuous geomagnetic folds + grazing fold-slope edge brightening (`foldGlow`), refined two-stage 557.7 nm emerald-teal -> cyan-jade -> 630.0 nm rose-violet emission spectra, early fragment `discard` on transparent / depth-occluded pixels (zero derivatives, zero `pow()`, strict `smoothstep(lo < hi)`), and a WCAG-calm additive HDR cap (`AURORA_MAX_HDR_CAP = 0.30`).
   - Updated shared-color pass viewport handling to call `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` cleanly for HiFi-TAA dynamic resolution.
3. **Node & Real Apple Metal 3 WebGPU Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned `'cylinder-shielded'` (O'Neill `ends: 'caps'`), `'wrecked'`, `shader-f16` vs `f32` WGSL static assertions (zero `pow(`, `AURORA_MAX_HDR_CAP`), and HiFi-TAA dynamic resolution (`640x360` internal viewport) in `pass.test.ts`.
   - Pinned real Apple Metal 3 O'Neill & wrecked `0`-draw/`0`-RGB skip, live animation delta vs exact `0`-pixel `reducedMotion` freeze across `+60 s`, `0` GPU validation errors, `lastUsedF16 === true`, and `1080p high` GPU `timestamp-query` budget with `isSoftwareWebGpuAdapter` SwiftShader CI guard in `pass.browser.test.ts`.

## Verification & measurements

- `pnpm exec biome check packages/render/src/rim-aurora/`: **PASS** (4 files, 0 issues)
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS** (0 errors)
- `node tools/check/src/cli.ts`: **PASS** (15/15 checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`)
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-aurora/ src/frame/passes.test.ts`: **PASS** (2/2 files, 6/6 tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/rim-aurora/aurora.test.ts`: **PASS** (1/1 file, 3/3 tests — web render-bridge 100% compatible)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-aurora/pass.browser.test.ts` (real Apple Metal 3 hardware GPU): **PASS** (1/1 file, 2/2 tests, `335 ms`, `0` GPU validation errors)
  - `gpu.rim-aurora 1080p high (f16=true, sw=false, instances=96 [8 overlapping 12-seg curtains]): p50 = 0.1084 ms, p95 = 0.1948 ms (n=6)`
  - O'Neill Option B (`ends: 'caps'`, `bands: 3`): `lastInstanceCount = 0`, `lastSkipReason = 'cylinder-shielded'`, `sumRgb = 0`
  - `reducedMotion` freeze across `+60 s`: `diffRgbPixels = 0` (live motion `diffRgbPixels > 0`)
