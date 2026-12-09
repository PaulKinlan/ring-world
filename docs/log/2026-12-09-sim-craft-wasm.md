# Session log — Issue #1941: `packages/sim/src/craft/` WAT/WASM RK2 flight physics & boost/drag kernel

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-sim-craft-wasm`
- **Issue:** `Closes #1941`
- **Owned files:** `packages/sim/src/craft/wasm/craft-kernel.wat`, `packages/sim/src/craft/wasm/craft-kernel.wasm`, `packages/sim/src/craft/wasm/build.ts`, `packages/sim/src/craft/wasm/bytes.ts`, `packages/sim/src/craft/wasm.ts`, `packages/sim/src/craft/wasm.test.ts`, `packages/sim/src/craft/step.ts`, `docs/log/2026-12-09-sim-craft-wasm.md` (`0` edits to `chord/**`, `packages/core`, or `pnpm-lock.yaml`)

## Implementation

- **`packages/sim/src/craft/wasm/craft-kernel.wat` (`3,715 B <= 4,096 B`, 0 imports, 1 page = 64 KiB):**
  - Exported `stepCraftTicks(ticks: i32)` executing `1..N` fixed-`dtS` simulation ticks over flat `f64[0..70]` linear memory (`RingSpec` constants, `CraftTierParams`, controls, mutable `CraftState` + `StepAux`), keeping RK2 substeps (`1..16` adaptive steps) and multi-tick loops strictly inside WASM registers/globals (`$g_aS`, `$g_aU`, `$g_aH`, `$g_rotAH`, `$g_ts0`, `$g_s`).
  - Implements exact Cody-Waite `ln(2)`-split degree-11 Horner `$exp` (`< 1e-12` parity vs `Math.exp` across all atmospheric altitudes and comfort roll damping), cubic Hermite atmospheric taper, rotating-frame Coriolis/centrifugal acceleration, exospheric pulse-drive blending (`rho < 0.05`), flycycle ground-effect hover cushion + trim + ridge-hop impulse, `$wrap_pos` across `ts0 = 0` seams and `1.5e10` great-ring coordinates, `enforceEnvelopes` (`maxU`, `maxH`, `maxSpeedMps`, `minClearanceM`), velocity clamps (`+-1e7 m/s`), comfort roll clamping, and telemetry updates.
- **`packages/sim/src/craft/wasm.ts` & `packages/sim/src/craft/step.ts`:**
  - Synchronous `new WebAssembly.Module` compilation from `CRAFT_KERNEL_WASM_B64` with transparent `workerd`/CSP fallback (`stepCraftTs`, `stepCraftTrajectoryTs`).
  - `stepCraft` automatically accelerates null-ground/water mounted (`flycycle` / `ship`) steps via `runCraftStepWasm`, and adds `stepCraftTrajectory(state, ring, controls, dtS, ticks, tuning?)` for batched multi-tick trajectory stepping (`30x` speedup). Calls with custom `Ground` / `Water` callbacks remain untouched on `stepCraftTs`.
- **`packages/sim/src/craft/wasm.test.ts`:**
  - Verifies `.wasm` magic bytes, `<= 4,096 B` limit (`3,715 B`), zero external imports, exact byte-for-byte disk match, `resolveWat2Wasm()`-gated `build.ts --check`, `< 1e-10..1e-6` parity across sea-level boost, atmospheric taper, pulse-drive transitions, 600-tick bishop vacuum conservation, great-ring `ts0 = 0` seam wraps, flycycle hover/hop/roll/reducedMotion, degenerate `RingSpec` / `NaN` / `1e200` clamps, `workerd` fallback, and Rule-9 `measureBudget` (`10x` constant CI ceiling).

## Benchmarks (`packages/sim/src/craft/wasm.test.ts`, Node `measureBudget`)

| Workload (`null` ground/water) | WASM (normalised) | TS Reference (normalised) | Raw Speedup |
| --- | --- | --- | --- |
| 16-substep orbital `stepCraft` (`ship`, `great` ring) | `0.494 us/tick` | `1.330 us/tick` | **`2.69x`** |
| 600-tick `ship` trajectory (`stepCraftTrajectory`) | `0.018 ms` | `0.539 ms` | **`30.16x`** |
| 600-tick `flycycle` trajectory (`stepCraftTrajectory`) | `0.021 ms` | `0.415 ms` | **`19.65x`** |

## Verification

- `node packages/sim/src/craft/wasm/build.ts --check`: `craft-kernel.wasm: 3715 bytes (<= 4096)` PASS
- `pnpm exec biome check packages/sim/src/craft/ docs/log/2026-12-09-sim-craft-wasm.md`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json`
- `pnpm --filter @arcward/sim exec vitest run src/craft/`
- `pnpm --filter @arcward/sim exec vitest run`
- `pnpm --filter @arcward/web run build`
- `pnpm turbo run typecheck lint --affected`
