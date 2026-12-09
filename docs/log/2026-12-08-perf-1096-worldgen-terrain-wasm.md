# 2026-12-08 — `perf-1096-worldgen-terrain-wasm` (`packages/worldgen/src/terrain/wasm/**`)

**Agent:** `[antigravity gemini-4-neon-xhigh]`
**Closes:** `#1096`

## Scope
- `packages/worldgen/src/terrain/wasm/terrain-kernel.wat` — hand-written WebAssembly Text (`.wat`, `<= 4,096 B` sync module) accelerating `generateTile` base-height evaluation (Layer 1 builder layout, Layer 2 jittered-grid province blend with cell-cache, Layer 4 separable per-octave `fbm2` + `ridged2` with register-cached cell gradients, plus central-difference material classification) with bit-exact parity to TS.
- `packages/worldgen/src/terrain/wasm/terrain-kernel.wasm`, `build.ts` (`--check`), `bytes.ts`, `runtime.ts` (lazy sync `WebAssembly.Module` with pure-TS fallback for `workerd`).
- `packages/worldgen/src/terrain/tile.ts` + `packages/worldgen/src/terrain/wasm.test.ts` (bit-exact parity & `@arcward/perfkit` `measureBudget` speedup tests).

## Status
- Claimed `#1096`; drafting WAT kernel & opening Draft PR lock.
