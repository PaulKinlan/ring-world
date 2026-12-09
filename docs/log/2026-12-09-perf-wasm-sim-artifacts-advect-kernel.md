# 2026-12-09 — `perf(sim/artifacts)` WAT/WASM RK2 bottle advection kernel (`#7299`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/perf-wasm-sim-artifacts-advect-kernel` (from `origin/main` `7c135180`)
Refs: `#736`

## Summary

Added a self-contained, zero-import hand-written WAT/WASM RK2 river-bottle advection kernel (`advect-kernel.wat` / `advect-kernel.wasm`) under `packages/sim/src/artifacts/wasm/` and wired it into `packages/sim/src/artifacts/advect.ts`, eliminating steady-state coordinate normalization heap allocations and JS `@arcward/core`/`Math.hypot`/`WeakMap` inner-loop overhead while preserving pure-TS automatic fallback and bit-exact (`0`-ULP) parity.

## Changes Made

1. **`packages/sim/src/artifacts/wasm/advect-kernel.wat`, `advect-kernel.wasm`, `build.ts`, `bytes.ts`**
   - Hand-written float64 WAT module (`2,860 bytes <= 4,096 B`), **`0` WASM imports** (enforced in `build.ts`), and fixed static 2-page linear memory (`(memory (export "mem") 2 2)` = `128 KiB`, `0` `memory.grow`).
   - Implemented exact IEEE 754 `$hypot` (overflow-safe `max * sqrt(1 + (min/max)^2)`), exponent-scaled exact `$fmod`, `$floorMod`, `$writeClampedPos`, `$deltaPosS`, `$scaledVelocity`, `$isDryOrShallow`, `$advLastSimS`, and `$addTraveled`.
   - Exported single-bottle state machine (`initBottleStep`, `beginSubstep`, `midSubstep`, `endSubstep`) plus linear-memory SOA batch pass (`advectUniformBatch` for up to `512` drifting bottles).

2. **`packages/sim/src/artifacts/wasm/runtime.ts` & `packages/sim/src/artifacts/advect.ts`**
   - `runtime.ts`: Pure-JS `B64_LUT` `atob`-free decoder (`decodeAdvectWasmB64`), `WebAssembly` absence / runtime-failure pure-TS fallback (`advectUniformBatchTs`), `encodeWaterKind`, and typed views (`stF64`, `stI32`, `bTs0..bState`).
   - `advect.ts`: Wired `stepRiverBottle` via `stepRiverBottleWasm` + `syncBottleFromWasm` while retaining the pure-TS fallback path identically.

3. **`packages/sim/src/artifacts/wasm/wasm.test.ts`**
   - Verified binary size (`2,860 B <= 4,096 B`), `0` imports, static 2-page memory (`131,072 B`), `build.ts --check`, `globalThis.atob = undefined` decoding, and `globalThis.WebAssembly = undefined` cold-start fallback.
   - Verified `0`-ULP (`Object.is`) differential parity across `presets.{small,great}`, `cylinderPresets.{islandThree,islandThreeBanded}`, positive/negative `s=0` seams, `-1e-15` wrap edge cases, `1e308` overflow, `NaN`/`Infinity`, stagnant 2-step stalls, sea/dry/shallow beaching, `120` steps inside a real `@arcward/worldgen` river channel, and `512`-bottle `advectUniformBatch`.
   - Verified `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`, `0` relative ratio assertions, Rule-9 `<= 10x` `normalisedMs` headroom caps):
     - `catchup1800` (`stepRiverBottle` `3600 s` / `1800` substeps): WASM `0.348 ms` vs TS `0.827 ms` (`2.37x` speedup, `runner=1.00`).
     - `batch512x32` (`advectUniformBatch` `512` bottles x `32` substeps): WASM `0.209 ms` vs TS `0.895 ms` (`4.28x` speedup, `runner=1.00`).
