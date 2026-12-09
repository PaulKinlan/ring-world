# 2026-12-09 — CPU WASM Kernel for `@arcward/render` Sky Delighters (`bounds.ts` & `schedule.ts`)

- **Tool / Model:** `[antigravity gemini-pro-next]` (`auto` / Gemini Pro Next)
- **Branch:** `antigravity/perf-wasm-render-sky-delighters-kernel` (`Refs #736`)
- **Scope (`owns`):**
  - `packages/render/src/sky-delighters/wasm/delighters-kernel.wat`
  - `packages/render/src/sky-delighters/wasm/delighters-kernel.wasm`
  - `packages/render/src/sky-delighters/wasm/build.ts`
  - `packages/render/src/sky-delighters/wasm/bytes.ts`
  - `packages/render/src/sky-delighters/wasm/runtime.ts`
  - `packages/render/src/sky-delighters/wasm/wasm.test.ts`
  - `packages/render/src/sky-delighters/bounds.ts`
  - `packages/render/src/sky-delighters/schedule.ts`
  - `docs/log/2026-12-09-perf-wasm-render-sky-delighters-kernel.md`

## What Was Built

1. **Hand-written WAT/WASM kernel (`delighters-kernel.wat` -> `delighters-kernel.wasm`):**
   - **Binary size:** `4,021 B` (strictly `<= 4,096 B` synchronous main-thread compilation cap).
   - **Imports:** `0` (`WebAssembly.Module.imports(mod).length === 0`).
   - **Memory:** Fixed 1-page static linear memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`).
   - **Self-contained math (<= 1-2 ULP):**
     - 3-stage Cody-Waite range reduction + 8-term zero-table Taylor recurrence `$trig` (`<= 2 ULP` for `|x| <= 1e6`, signed-zero safe).
     - Zero-table `tan(pi/12)` range-reduced 12-term alternating Horner `$atan_pos` (`<= 1 ULP` across `[0, +Inf]`).
     - Overflow/underflow-safe `$hypot3`, bit-exact `$floor_mod_1`, `$smoothstep`, `$norm3`, `$ortho_norm`, and bit-exact 32-bit avalanche `$mix32` / `$hash_f64`.
   - **Exports:** `mem`, `mix` (`mix32`), `fb` (`fillCameraFrustumBasis`), `pcb` (single & up-to-1024-cone batch `projectConeNdcBounds*`), `ng` (`computeNightGain`), `es` (`eclipseEdgeSignFromDayFraction`), `sr` (`computeSisterRings`), `em` (single & up-to-128-step batch `evaluateMeteors*`), `ec` (`evaluateCoronaInto`), and `as` (single & up-to-256-step batch `evaluateArchStorms*`).
2. **Runtime & pure-TS fallback (`runtime.ts`, `bounds.ts`, `schedule.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decoder with safe `=` padding handling (`Math.max(..., 0)`).
   - Lazy synchronous `WebAssembly.Module` + `WebAssembly.Instance` initialization with automatic fallback to exported `*Ts` reference implementations whenever `WebAssembly` is unavailable, restricted, or inputs exceed the `i32` cycle or `|angle| <= 1e6` range.
   - Added chunked SoA/packed batch APIs (`projectConeNdcBoundsBatch`, `evaluateMeteorsBatch`, `evaluateArchStormsBatch`) alongside drop-in wiring for existing single-call APIs (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, or `packages/core`).
3. **Differential parity & perfkit tests (`wasm.test.ts`):**
   - Verifies committed `.wasm` == `DELIGHTERS_KERNEL_WASM_B64`, `<= 4,096 B`, `WebAssembly.validate`, `0` imports, static 65,536 B memory (`0` `memory.grow`), and `B64_LUT` padding (with `0` unconditional `wat2wasm` spawns for CI compatibility).
   - Verifies full `WebAssembly === undefined` pure-TS fallback parity.
   - Differential parity across all `@arcward/ringspec` ring & cylinder presets, `s = 0` wrap seams, `-0`, `NaN`/`±Infinity`, collinear/zero vectors, `rawAbsS` overflow, extreme `|angle| > 1e6` & `|timeS| = 1e12` TS fallbacks, and multi-chunk batches (`1,500` cones, `300` meteor steps, `400` storm steps).

## Performance Measurements (`@arcward/perfkit` `measureBudget`, Node 25.3.0)

Measured via `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/` (`rounds: 5, warmups: 2, pauseMs: 10`, `0` raw `performance.now()`, Rule-9 constant `10x` upper-bound assertions only):

| Workload | WASM (`normalisedMs`) | Pure TS (`normalisedMs`) | Speedup | Rule-9 CI Cap (10x real budget) |
| --- | ---: | ---: | ---: | ---: |
| `cones64x1024` (`projectConeNdcBoundsBatch`, 65,536 cones) | `1.248 ms` | `2.654 ms` | `2.13x` | `< 100 ms` (real `10 ms`) |
| `meteors256x128` (`evaluateMeteorsBatch`, 32,768 steps) | `1.164 ms` | `12.855 ms` | `11.04x` | `< 100 ms` (real `10 ms`) |
| `storms128x256` (`evaluateArchStormsBatch`, 32,768 steps) | `0.608 ms` | `6.338 ms` | `10.42x` | `< 100 ms` (real `10 ms`) |
| `frame512` (512 single-call frames, 14 calls/frame incl. 9x `projectConeNdcBounds`) | `0.741 ms` | `0.670 ms` | `0.90x` | `< 150 ms` (real `15 ms`) |

*Note on `frame512`:* Individual JS-object frame calls incur 14 JS-to-WASM crossings per frame (including 9x 13-float `CameraFrustumBasis` copies for single-cone `projectConeNdcBounds`), totaling `1.45 us/frame` (`0.741 ms / 512`). Batch cone projection (`2.13x`) and batch meteor/storm sweeps (`11.04x` / `10.42x`) amortize the boundary crossing across linear memory.

## Verification

- `node packages/render/src/sky-delighters/wasm/build.ts --check` -> PASS (`delighters-kernel.wasm: 4021 bytes (<= 4096)`)
- `pnpm exec biome check packages/render/src/sky-delighters/bounds.ts packages/render/src/sky-delighters/schedule.ts packages/render/src/sky-delighters/wasm/` -> PASS (`Checked 6 files`, 0 errors, 0 warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/` -> PASS (`4` files, `31` tests: `bounds.test.ts` 3, `schedule.test.ts` 7, `pass.test.ts` 11, `wasm/wasm.test.ts` 10)
- `node tools/check/src/cli.ts` -> PASS (all 15 repo checks including `wasm-budget` and `perf-now`)
- `pnpm --filter @arcward/web run build` -> PASS (`✓ built in 937ms`)
