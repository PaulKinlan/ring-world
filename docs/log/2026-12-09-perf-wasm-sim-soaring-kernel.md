# WebAssembly Final-Glide & Total-Energy Variometer Solver for `packages/sim/src/soaring`

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-sim-soaring-kernel`
- **Base:** `origin/main` (`f0b751e3`)

## Summary

Implemented a zero-import, single-page (`65,536 B`, `0` `memory.grow`) hand-written WebAssembly kernel (`2,668 B <= 4,096 B`) for `packages/sim/src/soaring`, accelerating batched final-glide reach solving (`computeGlideReachBatch`) and Total-Energy variometer sequence evaluation (`stepVariometerBatch`), while upgrading `wrapDeltaAngle` in `packages/sim/src/soaring/computer.ts` to an O(1) modular wrap safe at arbitrary finite magnitudes (`±1e12`) and aligning `hypot2` across TS and WASM.

### Files Added / Modified
- `packages/sim/src/soaring/wasm/soaring-kernel.wat` — Hand-written float64 WAT solver (`2,668 B <= 4,096 B`, `0` imports, static 1-page memory):
  - `$fmod_pos` (fast paths + Veltkamp 27-bit split `twoProd`) & `$delta_pos_s` matching `@arcward/core` `deltaPosS` at 0-ULP parity across `s = 0` wrap seams.
  - `$exp_neg`: Cody-Waite range reduction (`LN2_HI`/`LN2_LO`) + IEEE bit-exact `2^-k` assembly + degree-12 Horner polynomial (`< 1e-12` integrated parity).
  - `$hypot2`: overflow-safe Euclidean distance.
  - `glide_reach_batch`: multi-target final-glide reachability, required altitude, arrival margin, max reach, and ETA solver (`<= 512` targets per chunk).
  - `vario_step_seq`: Total-Energy climb rate, thermal-core centering hints, O(1) modular yaw wrapping, and acoustic lift/sink/zero cue synthesis (`<= 512` ticks per call).
- `packages/sim/src/soaring/wasm/soaring-kernel.wasm` & `bytes.ts` — Compiled binary (`2,668 B`) and base64 payload.
- `packages/sim/src/soaring/wasm/build.ts` — `wat2wasm` compiler and `--check` verifier with fallback binary+TS sync check when `wat2wasm` is absent.
- `packages/sim/src/soaring/wasm/runtime.ts` — Pure-JS `B64_LUT` decoder (`0` `atob` / `Buffer`), `computeGlideReachBatch` (`1,024+` chunked), `stepVariometerBatch`, `wrapDeltaAngle`, `hypot2`, and transparent pure-TS fallback (`WebAssembly === undefined`, throwing `Module`, or mid-stream toggle).
- `packages/sim/src/soaring/computer.ts` — Uses O(1) `wrapDeltaAngle` and overflow-safe `hypot2`.
- `packages/sim/src/soaring/wasm.test.ts` — Binary invariant checks, 1,024-target 0-ULP `Object.is` glide parity, 512-tick vario parity (`< 1e-12`), fallback tests, and Rule-9 `10x` `measureBudget` benchmarks.

## Measurements (`measureBudget`)

- `soaring-kernel.wasm`: **2,668 bytes** (`<= 4,096 B`), `0` imports, static 1-page (`65,536 B`, `grow(1)` throws).
- `computeGlideReachBatch` (1,024 targets x 20 calls):
  - WASM: **0.182 ms** (TS fallback: **0.808 ms**, **4.43x speedup**, Rule-9 budget cap `20 ms`).
- `stepVariometerBatch` (512 ticks x 40 calls):
  - WASM: **0.177 ms** (TS fallback: **0.324 ms**, **1.83x speedup**, Rule-9 budget cap `20 ms`).
- `soaring.test.ts` scalar combined eval: `0.1446 us/eval` (real budget `5 us/eval`).

## Verification

- `node packages/sim/src/soaring/wasm/build.ts --check`: PASS (`2,668 B <= 4,096 B`)
- `pnpm exec biome check` (5 TS files): PASS (`0` fixes)
- `pnpm --filter @arcward/sim exec tsc --noEmit`: 0 errors
- `pnpm --filter @arcward/sim exec vitest run --project node` (run below)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web build`: PASS
- Diff IP scan: `IP_CLEAN`
