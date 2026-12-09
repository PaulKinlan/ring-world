# 2026-12-09 — `perf(render/craft-boost-gates)` WAT/WASM course & GPU pack kernel (`#7338`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/perf-wasm-render-craft-boost-gates-kernel` (from `origin/main` `cec73e5a`)
Refs: `#736`

## Summary

Added a self-contained, zero-import hand-written WAT/WASM kernel (`gates-kernel.wat` / `gates-kernel.wasm`) under `packages/render/src/craft-boost-gates/wasm/` and wired it into `packages/render/src/craft-boost-gates/courses.ts`, accelerating both `generateValleyBoostCourse` and per-frame zero-allocation `packBoostGatesInto` (eliminating per-gate `[rx, ry, rz]` / `[fs, fu]` tuple allocations and `@arcward/core` cross-module overhead) while preserving automatic pure-TS fallback.

## Changes Made

1. **`packages/render/src/craft-boost-gates/wasm/gates-kernel.wat`, `gates-kernel.wasm`, `build.ts`, `bytes.ts`**
   - Hand-written WAT module (`3,795 bytes <= 4,096 B`), **`0` WASM imports** (enforced in `build.ts`), and fixed static 1-page linear memory (`(memory (export "mem") 1 1)` = `64 KiB`, `0` `memory.grow`).
   - Implemented exact exponent-scaled IEEE 754 `$fmod`, `$floorMod`, `$deltaPosS`, 4-chunk exact Cody-Waite `pi/2` range reduction + fdlibm degree-13 `$kernelSin` / degree-14 `$kernelCos` (`<= 1 ULP` for `|x| < 1e9`), `$sincSafe`, `$cylinderCamRelPos`, `$safeUnit2`, `$hypot3`, `$writeNormBasis`, and SplitMix32 `$nextRand01`.
   - Exported `planCourseLayout` + `finalizeCourseGates` (valley slalom placement, `fromAbsS`, `deltaPosS` tangents) and `filterPackChunk` + `finalizePackUniforms` + 1-call `packVisibleGates` (distance culling, cylinder projection, `f32` back-to-front insertion sort, and 832-byte GPU uniform packing).

2. **`packages/render/src/craft-boost-gates/wasm/runtime.ts` & `packages/render/src/craft-boost-gates/courses.ts`**
   - `runtime.ts`: Pure-JS `B64_LUT` `atob`-free decoder (`decodeGatesWasmB64`), `getGatesWasmRuntime`/`isGatesWasmActive`/`setForceGatesTsFallback`, and static typed views over the 64 KiB linear memory.
   - `courses.ts`: Wired `generateValleyBoostCourse` (preserving `elevationAt` `try/catch` and `Number.isFinite` guards) and `packBoostGatesInto` (1-call `packVisibleGates` for `<= 24` gates, `24` + `512`-gate chunking for larger inputs, zero-allocation uniform copy, and automatic pure-TS fallback when `!rt` or `|yaw|, |pitch| >= 1e9`).

3. **`packages/render/src/craft-boost-gates/wasm/wasm.test.ts`**
   - Verified binary size (`3,795 B <= 4,096 B`), `0` imports, static 1-page memory (`65,536 B`), `build.ts --check`, `globalThis.atob = undefined` decoding, and `globalThis.WebAssembly = undefined` cold-start pure-TS fallback.
   - Verified differential parity vs pure TS across `presets.{small,great}`, `cylinderPresets.{islandThree,islandThreeBanded}`, `s = 0` seam wraps, throwing/`NaN` `elevationAt`, `> 512`-gate multi-chunk inputs, malformed/null/non-finite gate entries, `|yaw| = 1e12` fallback, `-0`/`NaN`/`Infinity`, and non-finite `camPos`.
   - Verified `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`, `0` relative ratio assertions, Rule-9 `<= 10x` `normalisedMs` caps):
     - `pack200x24` (`200x` `packBoostGatesInto` on `24` seam-straddling gates): WASM `0.276 ms` vs TS `0.408 ms` (`1.48x` speedup, `runner=1.00`).
     - `course200` (`200x` `generateValleyBoostCourse`): WASM `0.170 ms` vs TS `0.381 ms` (`2.24x` speedup, `runner=1.00`).
