# 2026-12-09 — perf-wasm-sim-craft-live-step-kernel (Refs #736, #2329)

- **Author:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-sim-craft-live-step-kernel` (from `origin/main` `6d2d0314`)
- **Owned files touched:**
  - `packages/sim/src/craft/step.ts`
  - `packages/sim/src/craft/wasm/live-kernel.wat`
  - `packages/sim/src/craft/wasm/live-kernel.wasm`
  - `packages/sim/src/craft/wasm/live-build.ts`
  - `packages/sim/src/craft/wasm/live-bytes.ts`
  - `packages/sim/src/craft/wasm/live.ts`
  - `packages/sim/src/craft/wasm/live.test.ts`
  - `docs/log/2026-12-09-perf-wasm-sim-craft-live-step-kernel.md`

## What Was Built

1. **Zero-import `4,015 B` (`<= 4,096 B`) synchronous WAT/WASM live-step kernel (`packages/sim/src/craft/wasm/live-kernel.wat` -> `live-kernel.wasm` / `live-bytes.ts`):**
   - Keeps `craft-kernel.wat` (`3,715 B`), `packages/sim/src/craft/wasm.ts`, and `packages/sim/src/craft/wasm.test.ts` untouched inside `#6571`'s strict `owns` scope.
   - Implements full live terrain/water-coupled RK2 `flycycle` and `ship` integration with:
     - `stepLiveConstant(supH)` for `ship` and locally constant `flycycle` support (flat ground, lakes, plateaus), tracking multi-substep `minSubH` (`f64[72]`) for `ship` cliff-transition safety.
     - `stepFlycyclePhase1(supH0, aheadH1)` -> `stepFlycyclePhase2(midSupH, aheadH2)` -> `finalizeLive(endSupH)` for 60 Hz dynamic sloped, stepped, and wavy terrain/water transitions.
     - Exact `< 1e-8` parity with `stepCraftTs` (13-term Horner `$exp` for `airDensityAt`, cubic Hermite hover-cushion feathering, slope feedforward look-ahead, ridge-hop impulse, exospheric pulse-drive capacitor drain, rotating-frame Coriolis/centrifugal acceleration, envelopes, telemetry).
2. **TypeScript runtime (`packages/sim/src/craft/wasm/live.ts`) + `stepCraft` integration (`packages/sim/src/craft/step.ts`):**
   - `stepCraft` routes `ground === null && water === null` to `runCraftStepWasm` and `ground !== null || water !== null` (`flycycle` / `ship`) to `runCraftLiveStepWasm`.
   - Zero-alloc hot path (`ensureLiveKernel` caching `WebAssembly.Instance` + 1-page `Float64Array`, primitive ring/control caches, `FLYCYCLE_LOOKAHEAD_S` fast path skipping `Math.sqrt` below look-ahead cap).
   - Clean fallback (`return false` -> `stepCraftTs`) when WebAssembly is disabled/unavailable (e.g. `workerd`/CSP or missing `atob`), on corrupted inputs, or on multi-substep cliff/step transitions (`steps > 1` with varying support height or below-zero `ship` step contact).
3. **Deterministic build & verification (`live-build.ts` + `live.test.ts`):**
   - Built deterministically via `/opt/homebrew/bin/wat2wasm` with `Buffer.compare === 0` (`live-build.ts --check`).
   - Verified zero-import WASM structure, `<= 4,096 B` cap, `atob=undefined` / `WebAssembly=undefined` / forced fallbacks, `< 1e-8` differential parity across 360-tick stepped/sloped/wavy + lake/river `flycycle` and 120-tick `ship` + 16-substep high-speed `ship` + sunken terrain + throwing ground/water + `NaN` state coordinates, and `@arcward/perfkit` `measureBudget` Rule-9 budgets.

## Measured Results

- `live-kernel.wasm` size: **4,015 bytes** (`<= 4,096 B`, zero imports).
- `vitest run src/craft/` (`63/63` tests across `8` test files):
  - `step.test.ts`: `flycycle=0.55 us` (down from `1.87 us` baseline), `ship=0.33 us` (down from `0.83 us` baseline).
  - `system.test.ts`: `stepWorld` `flycycle=8.34 us/tick`, `ship=5.06 us/tick` (down from `11.47 / 8.29 us/tick` baseline).
  - `wasm/live.test.ts` (`measureBudget`, Rule-9 `10x` ceiling `< 0.15 ms/tick`, real `< 0.015 ms/tick`):
    - `flat+lake flycycle`: `WASM=0.314 us` vs `TS=0.780 us` (**2.49x**)
    - `ship`: `WASM=0.221 us` vs `TS=0.774 us` (**3.50x**)
    - `16-substep live ship`: `WASM=0.207 us` vs `TS=0.779 us` (**3.76x**)
    - `wavy flycycle`: `WASM=0.539 us` vs `TS=1.077 us` (**2.00x**)
