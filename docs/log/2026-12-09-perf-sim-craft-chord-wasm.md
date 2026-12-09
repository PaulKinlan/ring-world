# Session log: `perf-sim-craft-chord-wasm` (#1532)

- **Tool & model:** `antigravity` (`[antigravity gemini-flash-next]`)
- **Date:** 2026-12-09
- **Issue:** #1532
- **Branch:** `antigravity/perf-1532-sim-craft-chord-wasm`

## What was done

Implemented a synchronous `<= 4,096 B` zero-import WAT/WASM acceleration kernel (`packages/sim/src/craft/chord/wasm/`) for the unclaimed rotating-frame ballistic chord solver and coast RK2 substepper in `@arcward/sim`:

1. **Zero-import WAT kernel (`chord-kernel.wat` -> `chord-kernel.wasm`, `3,241 B <= 4,096 B`):**
   - Pure IEEE-754 float64 `$sin_shifted` (Cody-Waite split `pi/2` range reduction + degree-15/16 polynomial), cancellation-free `$sin_minus_x`, and octant-reduced `$atan2` (`|u| <= tan(pi/12)`, degree-25 Taylor) with zero host imports.
   - Exported `planChord`: computes exact analytical ballistic chord injection, axis dead-zone `candidateT` nudge, axis-clearance rejection, and evaluates all 32 trajectory arc samples (`pos`, `velS/U/H`, `effectiveG`, `peakSpeedMps`, analytical `minEffectiveG`) in linear memory in a single JS->WASM call.
   - Exported `solveBallistic`: analytical straight-line inertial chord solver (`velS/U/H`, `phi`, `dx`, `dy`, `rMin`, `apexAltM`).
   - Exported `stepCoast`: batched RK2 `rotatingFrameAccel` substeps with `TILE_BASE_M = 64 m` carry wrapping and altitude/rim envelope clamping (`steps = 2..32`).
2. **Synchronous loader & `workerd`-safe fallback (`wasm/index.ts`, `solver.ts`, `step.ts`):**
   - Decodes `bytes.ts` without Node-only imports and compiles via `new WebAssembly.Module` inside a `try/catch` (returning `null` on Cloudflare `workerd` so pure-TS paths in `solver.ts` and `step.ts` execute seamlessly).
   - Wired `planChordHop` (`solver.ts`) and multi-substep `stepBallisticCoast` (`step.ts`, `steps > 1`) through `getChordWasmKernel()`.
   - Zero edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/sim/src/index.ts`, `sim/thermals`, or `sim/ecology`.
3. **Build verification & parity/budget tests (`wasm/build.ts`, `wasm/wasm.test.ts`):**
   - `build.ts --check` asserts byte-identical `.wasm` (`3,241 B <= 4,096 B`), `WebAssembly.validate`, and `bytes.ts`.
   - `wasm.test.ts` verifies zero host imports, parity across all 5 ring classes (`bishop`, `small`, `tuned`, `orbital`, `great`), `s = 0` seam wraps (`9.6e11 m`), zero-g hops, axis dead-zone nudges, axis-clearance rejection, `NaN` guards, multi-substep coast RK2 (`dt = 0.25 s`), and `@arcward/perfkit` `measureBudget` benchmarks with Rule-9 `10x` constant ceilings.

## Measurements & checks

Measured on macOS arm64 via `@arcward/perfkit` `measureBudget` (`round=10`, `warmup=2`):
- `chord-kernel.wasm`: `3,241 bytes` (`<= 4,096 B` cap, `0` imports).
- `planChordHop` (Great Ring `9.6e11 m` seam, zero-alloc preview): `1.21 us/call WASM` vs `4.06 us/call TS` (`3.36x` speedup; Rule-9 `10x` ceiling `50 us` vs `5.0 us` real budget).
- `stepCoast` (`0.25 s` Bishop coast RK2 multi-substep): `0.59 us/call WASM` vs `1.08 us/call TS` (`1.82x` speedup; Rule-9 `10x` ceiling `50 us` vs `5.0 us` real budget).
- Existing `chord.test.ts` `planChordHop` budget improved from `3.99 us/call` (baseline) to `1.27 us/call` (`budget = 50 us`).
