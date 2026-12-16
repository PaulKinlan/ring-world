# 2026-12-16: Fixed-Width WASM SIMD & Idle Disposal for `sim/{maneuvers,rim-ascender,system-space}` (#6808)

## Summary
Vectorized the remaining three `@arcward/sim` WAT/WASM kernels with fixed-width WASM SIMD (`f64x2` / `v128`, zero Relaxed SIMD opcodes, zero host imports, static 1-page memory / `0 memory.grow`, strictly `<= 4,096 B` synchronous compile cap) and wired `1,000 ms` `.unref()` idle instance disposal (`192 KiB -> 0 B` idle, `0 Date.now()`, cancelling pending idle timers on manual dispose, retaining cached `WebAssembly.Module` across idle cycles) under #6808 (Refs #5376).

## Kernel Changes & Invariants
| Module | `.wat` / `.wasm` | Bytes Before | Bytes After | `simdOps` | `relaxed` | Wrapper & Idle Disposal | Wrapper LOC |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: |
| `sim/maneuvers` | `packages/sim/src/maneuvers/wasm/maneuvers-kernel.wat` | `4,090` | `4,065` | `50` | `0` | `disposeManeuversWasmInstance()`, `getManeuversWasmMemoryBytes()`, `MANEUVERS_WASM_IDLE_MS = 1000` | `205` (`runtime.ts`), `6` (`bytes.ts`) |
| `sim/rim-ascender` | `packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wat` | `4,029` | `4,048` | `39` | `0` | `disposeRimAscenderWasmInstance()`, `getRimAscenderWasmMemoryBytes()`, `RIM_ASCENDER_WASM_IDLE_MS = 1000` | `458` (`runtime.ts`), `7` (`bytes.ts`) |
| `sim/system-space` | `packages/sim/src/system-space/wasm/space-kernel.wat` | `4,069` | `4,024` | `112` | `0` | `disposeSystemSpaceWasmInstance()` (clears `uploadedRing`/`uploadedPorts`), `getSystemSpaceWasmMemoryBytes()`, `SYSTEM_SPACE_WASM_IDLE_MS = 1000` | `263` (`index.ts`), `7` (`bytes.ts`) |

- **`sim/maneuvers`:** Replaced the scalar `$dec_n` loop with lane-parallel `$dec2` (`f64x2`), unrolled `$reset_ab` via `v128.store`, vectorized combo score/chain/peak updates in `$award_combo`, normalized `(rho/0.25, altM/11000)` in `f64x2`, vectorized state zero-stores, and vectorized the reduced-motion `(184, 192) -> (440, 448)` clamp.
- **`sim/rim-ascender`:** Vectorized `$hypot3` scaling/squaring in `f64x2`, vectorized climb segment peak tracking (`$peakGC`, `$peakME`) and energy work integration (`$totGD`) across `160..208`, and vectorized re-entry `$retroD` clamps and `$peakQH` peak tracking (`[48, 56]`).
- **`sim/system-space`:** Added `$dot2`, vectorized frame basis stores (`512..584`), `$ring_to_star_internal` & `$star_to_ring_internal` `(y, z)` transforms, and `$stepTickGuidance` guidance thrust, orbital damping, port velocity blending, position integration, relative offsets, and 16-sample trajectory preview output stores.

## Measurements (Before vs After on Local Node Runner)
- `sim/maneuvers` 126-craft batch (`measureBudget`, `20` reps):
  - Before: `41.88 us` WASM vs `40.22 us` TS (`factor=1.00`)
  - After: `39.09 us` WASM vs `40.52 us` TS (`factor=1.00`, `<= 2.5 ms` CI ceiling; `stepCraftManeuversInto` 1,000 ticks `0.189 ms` norm)
- `sim/rim-ascender` (`measureBudget`, `40` reps climb+reentry):
  - Before: `0.0126 ms/call` (`0.0118 ms` norm) vs `0.0425 ms/call` TS (`3.38x`); parity `maxClimbErr=4.441e-16`, `maxReentryErr=4.408e-15`
  - After: `0.0135 ms/call` (`0.0135 ms` norm) vs `0.0420 ms/call` TS (`3.11x`); `full eval+launch+reentry` `0.0117 ms/call` (`<= 0.5 ms` CI cap); parity preserved at `maxClimbErr=4.441e-16`, `maxReentryErr=4.408e-15` (`< 1e-12`)
- `sim/system-space` Great-ring orbital tick (`measureBudget`, `2,000` reps):
  - Before: `0.501 us` WASM vs `1.200 us` TS (`2.40x`); full system active tick `0.964 us/tick`
  - After: `0.524 us` WASM vs `1.186 us` TS (`2.26x`, `<= 15.0 us` CI cap); full system active tick `0.957 us/tick` (`<= 150 us` budget)

## Verification
- `node packages/sim/src/maneuvers/wasm/build.ts --check`: passed (`4,065 B <= 4,096 B`)
- `node packages/sim/src/rim-ascender/wasm/build.ts --check`: passed (`4,048 B <= 4,096 B`)
- `node packages/sim/src/system-space/wasm/build.ts --check`: passed (`4,024 B <= 4,096 B`)
- Targeted `vitest run` (`6` files, `39` tests): all `39/39` passed (`maneuvers`, `rim-ascender`, `system-space`, including `v128 > 0`, `relaxed == 0`, fake-timer `1,000 ms` idle disposal `65,536 B -> 0 B`, manual disposal timer cancellation, and cached `WebAssembly.Module` re-instantiation).
- Stage-1 off-GPU workspace check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`): executed against branch `HEAD` (`0` Chromium; receipt commented on the Draft PR).
