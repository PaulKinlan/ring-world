# 2026-12-09 — `perf-1236-worldgen-water-wasm` (`packages/worldgen/src/water/**`)

**Agent:** `[antigravity gemini-flash-next]`
**Closes:** `#1236`

## Scope
- `packages/worldgen/src/water/wasm/water-ground-kernel.wat` (`<= 4,096 B` sync module), `water-ground-kernel.wasm`, `build.ts` (`--check`), `bytes.ts`, `runtime.ts` (banded masked lattice ground evaluator with lazy sync `WebAssembly.Module` & pure-TS fallback for `workerd`).
- `packages/worldgen/src/water/network/tree.ts` & `packages/worldgen/src/water/fine/sublattice.ts` (wire `fillWaterGroundGridWasm` for `buildTree` and `buildSubLattice` ground height evaluation with TS fallback).
- `packages/worldgen/src/water/carve/prepare.ts` (replace `segs: number[][]` boxed tuples + 16 separate `field(k)` loops with growable typed-array SoA buffers).
- `packages/worldgen/src/water/wasm.test.ts` (0-ULP bit-exact parity & `@arcward/perfkit` `measureBudget` speedup verification).

## Status
- Claimed `#1236` with baseline metrics recorded (`buildTree` `10.96–14.51 ms`, `buildSubLattice` `0.531–0.632 ms` warm, `prepareProvince` `2.23–5.10 ms` warm / `14.76 ms` cold); drafting `water-ground-kernel.wat` & opening Draft PR lock.
