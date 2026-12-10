# 2026-12-10 — Rim Launch Plumes Pass Polish (`packages/render/src/rim-launch-plumes/**`, `?flags=rim-launch-plumes`, order `339`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#141`)
**Branch:** `antigravity/feat-render-rim-launch-plumes-polish`

## Summary

Hardened `RimLaunchPlumesPass` (`?flags=rim-launch-plumes`, order `339` — M6 Rim-Port Spinward Launch Plumes & Orbital Ascent Contrails) for defaulted O'Neill Option B classification, overflow-safe `ts0` wrapping, Metal 3 fast-math `NaN`/`+Inf`-safe HDR capping, `shader-f16 -> f32` pipeline compilation fallback, full day/night `reducedMotion` freeze, and `0`-byte steady-state uniform upload deduplication.

## Changes

1. **`packages/render/src/rim-launch-plumes/model.ts`:**
   - Exported overflow-safe `wrapRimLaunchAbsS(ts0, s, circumferenceM)` using modular tile counts (`TILE_BASE_M`) to eliminate float64 precision loss / `Infinity` on huge `ts0` values (`1e9+` wrap cycles).
   - Fixed `resolveRimLaunchHabitatMode(ring)` so closed O'Neill cylinders (`ends === 'caps'`) with trimmed/case-insensitive `generator === 'oneill-banded-v1'` and omitted or non-finite `bands` normalize to `mode: 'oneill-option-b'`, `bandPairs: 3` (preventing plumes from drawing across solid land strips), while preserving explicit Option A (`bands <= 1`) at `bandPairs: 0`.
   - Guarded `hashSeedUnit(seed: unknown, salt)` against non-bigint `ring.seed`, normalized `isWreckedRing` with trimmed lowercase comparison, sanitized `lightTimeS`, and froze `lightAtInto` under `reducedMotion` so day/night transitions (`t = 12` vs `t = 43_200`) still produce byte-identical uniforms (`0`-byte upload skip).
2. **`packages/render/src/rim-launch-plumes/rim-launch-plumes.wgsl`:**
   - Guarded `normalize(in.rawRay)` with `in.rawRay / max(1e-5, length(in.rawRay))`.
   - Clamped `rl.star.xyz` via ordered `>= 0.0` + `min(..., 64.0)` before `rl_f` (`f16`) casts.
   - Added Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampRimLaunchHdr(rgb, maxHdr)` replacing the bare `if (peak > maxHdr)` check so `NaN`/`+Inf`/negative channels never leak into the additive HDR buffer.
3. **`packages/render/src/rim-launch-plumes/pass.ts`:**
   - Exported `buildRimLaunchPlumesShaderWgsl(useF16 = false)`.
   - Added generation-guarded `shader-f16 -> f32` pipeline compilation fallback in `init()` plus post-`createBuffer` `#initToken` guard.
   - Exposed `lastUploadedBytes` & `lastUsedF16` telemetry (reset cleanly in `init()` and `destroy()`).
   - Added zero-alloc bit-exact `Uint32Array` `#lastUploadedUniforms` deduplication so unchanged steady-state `reducedMotion` and stationary frames upload **`0` bytes** (`lastUploadedBytes === 0`).
4. **`packages/render/src/rim-launch-plumes/pass.test.ts` & `pass.browser.test.ts`:**
   - Added Node unit coverage for defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands` -> `3` pairs, explicit `bands: 1` -> Option A), overflow-safe `wrapRimLaunchAbsS` at `1e9` cycles + non-bigint `seed` + `NaN` `lightTimeS`, trimmed/mixed-case `' Wrecked '`, day/night `reducedMotion` freeze (`t = 12` vs `t = 43_200`), `clampRimLaunchHdr` WGSL invariant, `shader-f16 -> f32` fallback, and `0`-byte steady-state upload deduplication.
   - Added real Apple Metal 3 WebGPU assertions for `pass.lastUploadedBytes === 0` under steady-state `reducedMotion` and `pass.lastUsedF16 === pass.usingF16`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/rim-launch-plumes/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-launch-plumes/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 9/9 PASS (`1.24 s`)**
  - `packRimLaunchPlumesInto normalised = 0.01708 ms/frame` (real target `< 0.05 ms/call`, 10x CI cap `0.5 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-launch-plumes/pass.browser.test.ts` (real Apple Metal 3 WebGPU): **1/1 file, 1/1 PASS (`255 ms`, `0` GPU validation errors)**
  - `gpu.rim-launch-plumes.encode normalised = 0.3900 ms/frame (sw=false)` (`< 5.0 ms` hardware cap; `lastUploadedBytes === 0` steady-state; `lastUsedF16 === usingF16`)
