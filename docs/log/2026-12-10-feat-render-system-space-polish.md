# 2026-12-10 — System Space Pass Polish (`packages/render/src/system-space/**`, `?flags=system-space`, order `335`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#143`)
**Branch:** `antigravity/feat-render-system-space-polish`

## Summary

Hardened `SystemSpacePass` (`?flags=system-space`, order `335` — star-centered whole-ring & O'Neill exterior orbital reveal pass) for defaulted O'Neill Option B `oneill-banded-v1` classification & exterior mirror/window rendering, overflow-safe modular `ts0` orbital phase wrapping, true `reducedMotion` shadow-square phase freeze, Metal 3 fast-math `NaN`/`+Inf`-safe `f32` HDR capping across both `fs` and `fsBeacon`, `shader-f16 -> f32` pipeline compilation fallback, and `0`-byte steady-state uniform upload deduplication.

## Changes

1. **`packages/render/src/system-space/types.ts` & `scene.ts`:**
   - Added `lastUsedF16` and `lastUploadedBytes` telemetry fields to `SystemSpacePassStats`.
   - Exported overflow-safe `wrapSystemSpaceAbsS(ts0, s, circumferenceM)` using `floorMod` + `TILE_BASE_M` and routed `safeThetaRad` through it so huge `ts0` values (`1e9+` wrap cycles) preserve sub-meter orbital phase precision without float64 loss or negative modulo.
   - Exported `systemSpaceBandPairCount(ring)` normalizing omitted/non-finite `bands` on closed cylinders (`ends === 'caps'`) with trimmed lowercase `generator === 'oneill-banded-v1'` to `3` pairs (`3L+3W`, preserving explicit Option A `bands <= 1` at `0`), and wired it into `resolveSystemSpaceHabitatMode` and `buildSystemSpaceUniformsInto`.
   - Froze `shadowPhase` (`rawShadowPhase`) when `reducedMotion === true` (`const timeS = reducedMotion ? 0 : rawTimeS`), guaranteeing byte-identical uniforms across arbitrary time jumps (`t = 10` vs `t = 43_200`) on shadow-square rings; normalized `breachStrengthForCondition` with trimmed lowercase matching.
2. **`packages/render/src/system-space/system-space.wgsl`:**
   - Added `const SS_MAX_HDR: f32 = 32.0;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampSystemSpaceHdr(rgb, maxHdr)` applied to BOTH `fs` and `fsBeacon` outputs.
   - Replaced the last bare `normalize(p.xy)` with `safeNormalize2(p.xy, vec2<f32>(1.0, 0.0))`.
   - Sanitized `starCol` via ordered `>= 0.0` + `min(..., 64.0)` before casting to `ssvec3` (`f16`).
3. **`packages/render/src/system-space/pass.ts`:**
   - Added generation-guarded `shader-f16 -> f32` base pipeline compilation fallback in `init()` plus post-`createBuffer` `#initToken` guard.
   - Exposed `lastUsedF16` and `lastUploadedBytes` on `this.stats` (reset cleanly in `init()` and `destroy()`).
   - Added zero-alloc bit-exact `Uint32Array` `#lastUploadedUniforms` deduplication so unchanged steady-state `reducedMotion` frames upload **`0` bytes** (`lastUploadedBytes === 0`, skipping `272 B` `writeBuffer`/frame).
4. **`packages/render/src/system-space/system-space.test.ts` & `pass.browser.test.ts`:**
   - Added Node unit assertions for `clampSystemSpaceHdr`, `SS_MAX_HDR`, zero bare `normalize(` in WGSL, defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands` -> `3` pairs, explicit `bands: 1` -> `0`), overflow-safe `wrapSystemSpaceAbsS` at `1e9` cycles, `reducedMotion` shadow-plate orbital phase freeze (`t = 10` vs `t = 43_200`), `shader-f16 -> f32` fallback, and `0`-byte steady-state upload deduplication.
   - Added real Apple Metal 3 WebGPU assertions for `pass.stats.lastUploadedBytes === 0` under steady-state `reducedMotion` and `pass.stats.lastUsedF16 === pass.usingF16`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/system-space/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/system-space/system-space.test.ts src/frame/passes.test.ts`: **2/2 files, 10/10 PASS (`1.47 s`)**
  - `[render-system-space #1394] uniform build: 0.0012 ms norm=0.0012 ms/call (factor=1.00, real budget=0.050 ms)`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts` (real Apple Metal 3 WebGPU): **1/1 file, 3/3 PASS (`516 ms`, `0` GPU validation errors)**
  - `[render-system-space #1394] gpu.system-space laptop (1920x1080): p50=0.4604 ms p95=0.8816 ms (frames=24)`
  - `[render-system-space #1394] gpu.system-space hero (2560x1440): p50=0.7865 ms p95=0.7910 ms (frames=24)`
  - `lastUploadedBytes === 0` steady-state `reducedMotion`; `lastUsedF16 === usingF16`
