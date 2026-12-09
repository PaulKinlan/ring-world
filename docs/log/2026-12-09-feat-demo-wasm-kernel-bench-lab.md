# Log: WAT/WASM Kernel Bench & Parity Lab (`demos/wasm-kernel-bench-lab`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Task:** Refs #736 — standalone Rule-6 interactive browser demo & benchmark suite (`demos/wasm-kernel-bench-lab/*`)
- **Branch:** `antigravity/feat-demo-wasm-kernel-bench-lab`

## What Was Done

Created standalone interactive browser demo under `demos/wasm-kernel-bench-lab/` with zero edits to `packages/**`, `apps/**`, `packages/core`, lockfiles, or workflows:

1. [`demos/wasm-kernel-bench-lab/benchmarks.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/benchmarks.ts):
   - Defines 10 reproducible WASM-vs-Pure-TS benchmarks across `@arcward/detmath`, `@arcward/noise`, `@arcward/worldgen`, `@arcward/sim`, and `@arcward/audio`, importing strictly from public package barrels (`src/index.ts` + `@arcward/detmath`'s documented `workerd.ts` entry).
   - Implements live `WebAssembly.Module.imports()` / `exports()` ABI inspection (`auditLiveWasmModules()`) and IEEE-754 float64 / float32 ULP parity verification (`float64UlpDiff`, `float32UlpDiff`, `compareFloat64Parity`).
2. [`demos/wasm-kernel-bench-lab/ts-fallback.worker.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/ts-fallback.worker.ts):
   - Dedicated ES module Web Worker that primes `@arcward/detmath` live bindings first and disables `WebAssembly.Module` in its isolated realm before importing `@arcward/worldgen`, `@arcward/sim`, and `@arcward/audio`, running genuine production Pure-TS fallback code without modifying runtime packages.
3. [`demos/wasm-kernel-bench-lab/index.html`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/index.html) & [`demos/wasm-kernel-bench-lab/main.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/main.ts):
   - `innerHTML`-free, `!important`-free, WCAG AA responsive UI with `prefers-reduced-motion`, `forced-colors: active`, `:focus-visible`, domain filters, `1x`/`4x` scale toggles, single-kernel and batch benchmark runners, paired SVG speedup bar chart, byte-budget gauges, and JSON report copy.
4. [`demos/wasm-kernel-bench-lab/lab.test.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/lab.test.ts) & [`demos/wasm-kernel-bench-lab/README.md`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/demos/wasm-kernel-bench-lab/README.md):
   - Verifies all 10 benchmarks + parity + live `WebAssembly.Module` budgets (`<= 4,096 B`) + zero-import checks + DOM UI + zero-`innerHTML` / zero-`!important` rules (`0` raw `performance.now()` in `*.test.ts`).

## Measured Verification & Numbers

- `pnpm exec vitest run demos/wasm-kernel-bench-lab/lab.test.ts`: PASS (`3/3` tests).
  - `detmath-trig`: `0.0430 ms` vs `0.2288 ms` (`5.32x`, `0` f64 ULP)
  - `detmath-elem`: `0.0205 ms` vs `0.1091 ms` (`5.33x`, `0` f64 ULP)
  - `detmath-pow`: `0.1253 ms` vs `0.4888 ms` (`3.90x`, `0` f64 ULP)
  - `noise-fractal`: `0.3410 ms` vs `2.4357 ms` (`7.14x`, `0` f64 ULP)
  - `noise-tile`: `0.5714 ms` vs `5.5210 ms` (`9.66x`, `0` f64 ULP)
  - `worldgen-overview`: `1.0267 ms` vs `4.2904 ms` (`4.18x`, `0` f64 ULP)
  - `worldgen-terrain`: `2.2198 ms` vs `15.4065 ms` (`6.94x`, `0` f64 ULP)
  - `sim-craft`: `0.4930 ms` vs `0.6323 ms` (`1.28x`, `0` f64 ULP)
  - `sim-presence`: `0.1130 ms` vs `0.0866 ms` (`0.77x`, `0` f64 ULP)
  - `audio-music`: `2.4632 ms` vs `7.0009 ms` (`2.63x`, `4.5e-13`, `1` f32 ULP)
  - Geometric mean: `3.76x`; `detmath` suite `measureBudget`: `20.478 ms` (`factor=1.00`, Rule-9 budget `200 ms`, 10x CI cap `2,000 ms`).
- Final check results on final commit recorded in commit/PR verification below.
