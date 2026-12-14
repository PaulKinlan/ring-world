# 2026-12-14 — `perf(sim/fauna)`: keep fauna WASM SoA resident across ticks and expand `v128` SIMD (`#6152`)

- **Issue:** Closes #6152 (refs #5376)
- **Branch:** `antigravity/perf-6152-fauna-wasm-residency-simd`
- **Scope:** Strictly `packages/sim/src/fauna/**` and this log file (zero `packages/core` or `pnpm-lock.yaml` edits).

## Baseline Investigation Plan

- Capture post-Round-1 `sim-tick.bench.ts` baseline (`stationary`, `cruise-60mps`, `fast-flight-150mps`, `cell-boundary-crossing`) on `origin/main` (`e360f9de0`).
- Inspect `packages/sim/src/fauna/wasm/index.ts`, `packages/sim/src/fauna/wasm/fauna-kernel.wat`, `packages/sim/src/fauna/steering.ts`, `packages/sim/src/fauna/local-window.ts`, and `packages/sim/src/fauna/state.ts` for:
  - Per-tick JS <-> WASM TypedArray marshaling overhead (14 array copies per tick) -> resident WASM linear-memory SoA views / dirty-only sync with clean ring-switch reset.
  - Per-creature JS `ground.heightAt` queries -> cached/batched lookups where physically sound and bit-deterministic.
  - Fixed-Width `v128` SIMD (`0` Relaxed SIMD) expansion in `fauna-kernel.wat` (checking raw `.wasm` `<= 4,096 B` budget).
