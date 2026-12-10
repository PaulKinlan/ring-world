# 2026-12-10 — Pure Hand-Written WAT/WASM RK4 Ballistic Coriolis Hop Solver (`Refs #173`)

- **Agent / tool:** Antigravity (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-sim-coriolis-hops`
- **Issue:** `Refs #173` (Mechanic #1 anti-spin ballistic Coriolis hop solver WAT/WASM acceleration)

## What changed

- **`packages/sim/src/coriolis-hops/wasm/coriolis-hops-kernel.wat`** (compiled to **`coriolis-hops-kernel.wasm`**, **`2,293 B <= 4,096 B`**):
  - Pure hand-written zero-import WebAssembly (`WebAssembly.Module.imports === []`), static 1-page (`65,536 B`) linear memory (`(memory (export "memory") 1 1)`), zero `memory.grow`.
  - Exports `memory` and `solve_hop(...)`: runs the full IEEE-754 `f64` 4th-order Runge-Kutta rotating-frame ballistic hop integration, exact zero-crossing apex probe (preserving full-step deltas in locals without recomputing the step), RK4 secant touchdown refinement, strided trajectory sampling (`0..256` samples in static memory), angular-momentum conservation drift, and overflow-safe `hypot2`/`hypot3` using native hardware `f64.sqrt`.
- **`packages/sim/src/coriolis-hops/wasm/build.ts` & `bytes.ts`**:
  - Compiles `.wat -> .wasm` via `wat2wasm`, enforces `WebAssembly.validate` + `<= 4,096 B` synchronous cap, and generates base64 `SIM_CORIOLIS_HOPS_KERNEL_WASM_B64`; supports `--check` verification.
- **`packages/sim/src/coriolis-hops/wasm/runtime.ts`**:
  - Pure-JS RFC 4648 `decodeBase64Pure` (zero `atob` / `Buffer` dependency), synchronous `new WebAssembly.Module` + `new WebAssembly.Instance`, zero-alloc `solveCoriolisHopWasmInto`, and clean fallback whenever `WebAssembly` is unavailable, throws, or is disabled via `setCoriolisHopsWasmEnabled(false)`.
- **`packages/sim/src/coriolis-hops/model.ts`**:
  - Transparently wires `solveCoriolisHopWasmInto` inside `solveCoriolisHop` (automatically accelerating `compareDirectionalHops` as well) while preserving exact pure-TS fallback and leaving all public APIs (`public.ts` / `packages/sim/src/index.ts`) unchanged.
- **`packages/sim/src/coriolis-hops/wasm.test.ts`**:
  - Verifies binary size (`2,293 B <= 4,096 B`), `0` imports, static 1-page memory, `0` `memory.grow`, pure-JS base64 byte-for-byte match, `< 1e-12` differential parity across all 5 ring presets (`bishop`, `small`, `orbital`, `tuned`, `great`), anti-spin cancellation (`v_s = -v_spin` weightless escape), `0/1/16/64/256` sample counts, grounded launch, `-0` / `ts0 = 1e308` / `s = 0` seam wrap, `NaN`/degenerate `RingSpec`, `WebAssembly` missing/throwing fallback, and Rule-9 `measureBudget`.

## Measurements & Verification

### Off-GPU checks (prior to `[gpu-lock]` browser pass)
- `node --experimental-strip-types packages/sim/src/coriolis-hops/wasm/build.ts --check`: PASS (`2,293 B <= 4,096 B`).
- `pnpm exec biome check` on `packages/sim/src/coriolis-hops/`: PASS (`0` warnings, `0` fixes).
- `pnpm --filter @arcward/sim run typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 10 src/coriolis-hops/wasm.test.ts src/coriolis-hops/coriolis-hops.test.ts`: PASS (`2/2` files, `9/9` tests x10):
  - `solveCoriolisHop` Rule-9 `measureBudget`: WASM `raw=0.0107–0.0109 ms/call, norm=0.0107–0.0109 ms/call` vs TS `norm=0.0184–0.0211 ms/call` (**`1.72x–1.93x` speedup**, real budget `<= 0.05 ms`, `10x` cap `0.50 ms`).
  - `coriolis-hops.test.ts` `solve+eval`: `raw=0.0021–0.0028 ms/call, norm=0.0021–0.0026 ms/call`.
- `pnpm check --browser=none`: PASS on `cbfff8eef` in `39 s` (`17/17` repo checks incl. `wasm-budget`, `@arcward/sim`, `@arcward/web`, `@arcward/collector`).

### Full `pnpm check` (`[gpu-lock]`)
- Uncached `pnpm check` on merge commit `51d72914e` (identical code to pushed HEAD): **`pnpm check passed on 51d72914e in 32 s`** (`17/17` repo checks `2.7 s` incl. `wasm-budget`, `build.ts --check` `2,293 B <= 4,096 B`, `@arcward/sim` lint/typecheck/`test:node` + `@arcward/sim:test:browser` `1/1` file / `3/3` tests in `3.34 s`, `@arcward/web` build/typecheck/`test:node`, `@arcward/collector` `test:node` + dry-run build).
