# 2026-12-10 — Thermal Eagles Pass Polish (`packages/render/src/thermal-eagles/**`)

- **Agent:** `antigravity gemini-4-neon` (`waterfalls`)
- **Branch:** `antigravity/feat-render-thermal-eagles-polish`
- **Scope (`6` files):**
  - `packages/render/src/thermal-eagles/thermal-eagles.wgsl`
  - `packages/render/src/thermal-eagles/placement.ts`
  - `packages/render/src/thermal-eagles/pass.ts`
  - `packages/render/src/thermal-eagles/pass.test.ts`
  - `packages/render/src/thermal-eagles/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-thermal-eagles-polish.md`

## Changes
1. **`thermal-eagles.wgsl`:**
   - Replaced both Early-Z-breaking `discard;` statements (`distFade <= 0.005` and `alpha <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added vertex-stage `distFade <= 0.005` cull with zero-initialized varyings.
   - Replaced all three bare `normalize(...)` calls (`quadRight`, `camBillboardUp`, `quadFwd`) with guarded `v / max(1e-4, length(v))`, clamped packed `f16` varyings to finite ranges and `params.starRgb.xyz` to `[0, 64]`, and replaced channel-clipping `min(rawRgb, hdrCap)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampThermalEaglesHdr(rgbIn, capIn)` (`TE_HDR_CAP = 0.46`).
2. **`placement.ts`:**
   - Exported `THERMAL_EAGLES_HDR_CAP = 0.46`, `thermalEaglesOneillBandPairCount(ring)` (handling explicit even/odd `bands >= 2`, defaulted capped `oneill-banded-v1` with omitted/non-finite `bands` -> `3`, Option A `bands <= 1` and open `'rim'` rings -> `0`), and zero-alloc multi-tile `isThermalEaglesPosInOneillWindow(ring, pos)`.
   - Evaluated window strip phase directly against `thermalEaglesOneillBandPairCount(ring)` so defaulted `oneill-banded-v1` cylinders strictly exclude glass window strips with `0` draws.
   - Keyed the cell cache on `thermalEaglesOneillBandPairCount(ring)` and trimmed lowercase `ring.generator`; normalized `BARREN_THERMAL_GENERATORS` and `THERMAL_RICH_GENERATORS` lookups; guarded non-finite `airDensity`, `luminositySun`, `camAbsS`, `camU`, and `ring.widthM`; added `lastUsedF16` and `lastUploadedBytes` to `ThermalEaglesPassStats`.
3. **`pass.ts`:**
   - Exported prebuilt `THERMAL_EAGLES_SHADER_F16_WGSL`, `deviceHasShaderF16`, `THERMAL_EAGLES_PASS_ORDER`, `THERMAL_EAGLES_HDR_CAP`, `ThermalEaglesPassOptions`, and options-capable `createThermalEaglesPass(opts?)` (`default === createThermalEaglesPass`).
   - Fixed the coalesced-pass guard bug that previously required standalone `colorView`/`depthView`/`encoder` even when `sharedColorPass` was present and missed `shared.hasReadOnlyDepth`: `encode()` now evaluates `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and checks standalone targets only when `!canCoalesce`, strictly before probing or `writeBuffer`.
   - Hardened `init()` with cleanup-first `destroy()`, `.catch` sync `createRenderPipeline` fallback, `f16 -> f32` fallback, dual async token guards, and `try/catch` buffer teardown; froze `lightAtInto` timestamp to `THERMAL_EAGLES_FROZEN_TIME_S` under `reducedMotion`, wrapped live `simTimeS` via `floorMod(safeTimeS, 8192)`, and added zero-alloc `#uploadedParams`/`#uploadedInstances` deduplication (`lastUploadedBytes === 0` steady state, reset cleanly in `init()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/thermal-eagles/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/thermal-eagles/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 8/8 PASS** (`cpu.thermal-eagles warm pack: 0.0270 ms raw (0.0270 ms norm, factor=1.00)` vs `< 0.15 ms` budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/thermal-eagles/pass.browser.test.ts`: **1/1 file, 3/3 PASS (`172 ms`)** on real Apple Metal 3 Chromium WebGPU (`f16=true, sw=false, drawn=96, calls=1: p50=0.1061 ms p95=0.1079 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady-state, defaulted Option B `0`-draw exclusion)
