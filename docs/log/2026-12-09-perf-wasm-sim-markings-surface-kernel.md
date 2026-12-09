# 2026-12-09 — `perf(sim/markings)` WAT/WASM surface frame & seam normalizer kernel (`#7460`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/perf-wasm-sim-markings-surface-kernel` (from `origin/main` `6c62391a`)
Refs: `#736`

## Summary

Added a self-contained, zero-import hand-written WAT/WASM kernel (`markings-kernel.wat` / `markings-kernel.wasm`) under `packages/sim/src/markings/wasm/` and wired it into `packages/sim/src/markings/surface.ts`, accelerating surface normal & orthonormal Rodrigues-rolled tangent frame construction, shelter probe setup, and `s = 0` seam position normalization with automatic pure-TS fallback.

## Changes Made

1. **`packages/sim/src/markings/wasm/markings-kernel.wat`, `markings-kernel.wasm`, `build.ts`, `bytes.ts`**
   - Hand-written float64 WAT module (`2,531 bytes <= 4,096 B`), **`0` WASM imports** (enforced in `build.ts`), and fixed static 1-page linear memory (`(memory (export "mem") 1 1)` = `64 KiB`, `0` `memory.grow`).
   - Implemented exact exponent-scaled IEEE 754 `$fmod`, `$floorMod`, `$normalisePos`, 4-chunk exact Cody-Waite `pi/2` range reduction + fdlibm `$kernelSin`/`$kernelCos` (`<= 1 ULP` for `|x| < 1e9`), rescaling-safe `$normalizeVec3`, and `$solveFrameCore` (viewer-facing normal flip, yaw-aligned tangent projection with collinear fallback, optional Rodrigues roll rotation, and `-0.35` ceiling shelter check).
   - Exported scalar `prepareSurfaceHit` & `solveSurfaceFrame` plus 512-item SOA batch entry points `solveSurfaceFrameBatch` & `normalisePosBatch`.

2. **`packages/sim/src/markings/wasm/runtime.ts` & `packages/sim/src/markings/surface.ts`**
   - `runtime.ts`: Pure-JS `B64_LUT` `atob`-free decoder (`decodeMarkingsWasmB64`), `getMarkingsWasmRuntime`/`isMarkingsWasmActive`/`setForceMarkingsTsFallback`, typed linear-memory views, and chunked SOA batch APIs `solveSurfaceFrameBatch` & `normalisePosBatch` (with pure-TS reference fallbacks and `|angle| >= 1e9` fallback).
   - `surface.ts`: Wired `sampleMarkingSurface` via `prepareSurfaceHit` + `solveSurfaceFrame` (eliminating intermediate `viewDirection`/`backFallback`/`baseT` tuple allocations), preserving automatic pure-TS fallback when `!rt` or `|angle| >= 1e9`.

3. **`packages/sim/src/markings/wasm/wasm.test.ts`**
   - Verified binary size (`2,531 B <= 4,096 B`), `0` imports, static 1-page memory (`65,536 B`), `build.ts --check`, `globalThis.atob = undefined` decoding, and `globalThis.WebAssembly = undefined` cold-start pure-TS fallback.
   - Verified `0`-ULP (`Object.is`) `normalisePosBatch` parity and `<= 1e-13` `solveSurfaceFrameBatch` / `sampleMarkingSurface` parity across `presets.{small,great}`, `cylinderPresets.{islandThree,islandThreeBanded}`, `s = 0` seams, `-1e-15` wraps, collinear normal fallbacks, Rodrigues roll, `1e200` gradients, `1e12` fallback, `-0`/`NaN`, `1,037`-item multi-chunk batches, and real `@arcward/worldgen` terrain + rock overhang volumes.
   - Verified `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`, `0` relative ratio assertions, Rule-9 `<= 10x` `normalisedMs` caps):
     - `frame20x512` (`20x512` `solveSurfaceFrameBatch`): WASM `0.653 ms` vs TS `0.777 ms` (`1.19x` speedup, `runner=1.00`).
     - `norm40x512` (`40x512` `normalisePosBatch`): WASM `0.104 ms` vs TS `0.458 ms` (`4.40x` speedup, `runner=1.00`).
