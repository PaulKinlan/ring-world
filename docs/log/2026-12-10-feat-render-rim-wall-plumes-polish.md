# 2026-12-10 — Rim Wall Plumes Pass Polish (`packages/render/src/rim-wall-plumes/**`, `?flags=rim-wall-plumes`, order `313`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#142`)
**Branch:** `antigravity/feat-render-rim-wall-plumes-polish`

## Summary

Hardened `RimWallPlumesPass` (`?flags=rim-wall-plumes`, order `313` — M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades) for defaulted O'Neill Option B `oneill-banded-v1` classification & glass-bay exclusion (both WASM and TS paths), overflow-safe `ts0` wrapping, Metal 3 fast-math `NaN`/`+Inf`-safe `f32` HDR capping, `shader-f16 -> f32` pipeline compilation fallback, full day/night `reducedMotion` freeze, and `0`-byte steady-state uniform + instance upload deduplication.

## Changes

1. **`packages/render/src/rim-wall-plumes/types.ts` & `model.ts`:**
   - Exported overflow-safe `wrapRimWallPlumesAbsS(ts0, s, circumferenceM)` using modular tile counts (`TILE_BASE_M`) to avoid float64 precision loss / `Infinity` on huge `ts0` values.
   - Exported `rimWallPlumesBandPairCount(ring)` normalizing omitted/non-finite `bands` on closed cylinders (`ends === 'caps'`) with trimmed lowercase `generator === 'oneill-banded-v1'` to `3` pairs (`3L+3W`, preserving explicit Option A `bands <= 1` at `0`).
   - Wired `rimWallPlumesBandPairCount(ring)` into `resolveRimWallPlumesHabitatMode`, `isRimWallPlumeInOneillWindow` (evaluating strip phase directly against `pairs`), and `packRimWallPlumesInto` (`pairs` passed to both the 1,792 B WASM kernel and TS fallback) so defaulted Option B cylinders exclude glass bays cleanly.
   - Normalized `ring.condition` wrecked check with trimmed lowercase comparison and added `lastUsedF16` & `lastUploadedBytes` to `RimWallPlumesPassStats`.
2. **`packages/render/src/rim-wall-plumes/rim-wall-plumes.wgsl`:**
   - Added Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampRimWallPlumesHdr(rgb, maxHdr)` replacing the `f16` `if (peak > safeCap)` clamp.
   - Zero-initialized every `VsOut` varying before the early vertex cull return.
   - Replaced bare `normalize(u.sunDir.xyz)`, `normalize(nLocal)`, and `normalize(cylinderRotateNormal(...))` with length-guarded `v / max(1e-5, length(v))`.
   - Sanitized `baseAfterHaze` and `u.starCam.xyz` via ordered `>= 0.0` + `min(..., 64.0)` before `rwpf16`/`rwpvec3` (`f16`) casts.
3. **`packages/render/src/rim-wall-plumes/pass.ts`:**
   - Upgraded `camS` to overflow-safe `wrapRimWallPlumesAbsS(...)`, froze `lightAtInto` under `reducedMotion` (`0` vs live `safeViewTime`), and replaced negative-prone `ctx.timeS % 3600` with `floorMod(ctx.timeS, 3600)`.
   - Added generation-guarded `shader-f16 -> f32` pipeline compilation fallback in `init()` while preserving async->sync fallback per shader variant.
   - Added zero-alloc bit-exact `Uint32Array` `#lastUploadedUniforms` and `#lastUploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`, skipping up to `4,688 B` `writeBuffer`/frame, reset cleanly in `init()`/`destroy()`).
4. **`packages/render/src/rim-wall-plumes/pass.test.ts` & `pass.browser.test.ts`:**
   - Added Node unit coverage for `clampRimWallPlumesHdr`, defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands` -> `3` pairs, explicit `bands: 1` -> `0`, glass-bay exclusion in WASM + TS), overflow-safe `wrapRimWallPlumesAbsS` at `1e9` cycles, trimmed/mixed-case `' Wrecked '`, `shader-f16 -> f32` fallback, and `0`-byte steady-state `reducedMotion` upload deduplication across day/night time advances (`t = 43_200`).
   - Added real Apple Metal 3 WebGPU assertions for `pass.getStats().lastUploadedBytes === 0` and `lastUsedF16 === usingF16`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/rim-wall-plumes/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-wall-plumes/ src/frame/passes.test.ts`: **3/3 files, 11/11 PASS (`1.03 s`)**
  - `[rim-wall-plumes-wasm] open: WASM=0.591us vs TS=1.537us (2.60x); optB: WASM=1.274us vs TS=7.438us (5.84x)`
  - `packRimWallPlumesInto raw=0.0014ms norm=0.0014ms (curtains=14, factor=1.00)` (budget `< 0.08 ms` real, `0.80 ms` CI cap)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-wall-plumes/pass.browser.test.ts` (real Apple Metal 3 WebGPU): **1/1 file, 2/2 PASS (`243 ms`, `0` GPU validation errors)**
  - `gpu.rim-wall-plumes 1080p high (f16=true, sw=false, curtains=12, calls=1): p50 = 0.2539 ms, p95 = 3.1870 ms (n=6)` (`< 1.5 ms` hardware cap; `lastUploadedBytes === 0` steady-state; `lastUsedF16 === true`)
