# 2026-12-10 — WAT/WASM L0 Tile Kernel for `mangrove-deltas-v1`

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/perf-wasm-worldgen-mangrove-deltas-kernel`
- **Scope:** `packages/worldgen/src/generators/mangrove-deltas-wasm/{mangrove-deltas-kernel.wat,mangrove-deltas-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}` + `packages/worldgen/src/generators/mangrove-deltas-v1.ts` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, or `pnpm-lock.yaml`).

## Summary
Implemented a zero-import, static 2-page (128 KiB, `0` `memory.grow`) WAT/WASM L0 tile acceleration kernel for the built-in **`mangrove-deltas-v1`** pluggable world generator (Refs `#736`, `#2219`):
- **`mangrove-deltas-kernel.wat` -> `mangrove-deltas-kernel.wasm`:** `2,835` bytes (`<= 4,096 B` synchronous main-thread compilation cap), `0` WASM imports, separable 67x67 `fbm2`/`ridged2` noise evaluation (`BUF_A` macro, `BUF_B` local detail, `BUF_C` braided ridge + inline 1-octave mangrove mound reusing `COL_PREP`), in-place `f32` heightfield writeback + exact `minH`/`maxH` + `65x65` material classification (`water`, `sand`, `rock`, `grass`).
- **`build.ts` & `bytes.ts`:** Reproducible `wat2wasm` build + `--check` verification enforcing `WebAssembly.validate`, `0` imports, and `<= 4,096 B`.
- **`runtime.ts` & `mangrove-deltas-v1.ts`:** Custom LUT base64 decoder (zero `atob`/`Buffer`), lazy synchronous `WebAssembly.Module` + `WebAssembly.Instance`, seed-hash cache per octave, transparent fallback to pure TS when `WebAssembly` is undefined or `Module()` throws (CSP/restricted runtimes).
- **`wasm.test.ts`:** Differential **0-ULP** height + exact material parity across open rings (`small`, `bishop`, `great`), `s = 0 / C` wrap seams, closed cylinders (including non-PoT L7 `ts = 2`), `-0`/`NaN` guards, multi-ring isolation, buffer independence, `--check`, and `@arcward/perfkit` `measureBudget`.

## Measurements & Checks
- **Binary size:** `2,835` bytes (`<= 4,096 B`), `0` WASM imports, static `2`-page (`131,072 B`) memory (`0` `memory.grow`).
- **L0 tile (`presets.bishop`, `level: 0, ts: 5, tu: 1`) via `@arcward/perfkit` `measureBudget`:**
  - WASM: `0.231 ms` (`normalisedMs = 0.231 ms`, `runnerFactor = 1.00`, real budget `20 ms`, Rule-9 10x cap `200 ms`)
  - Pure TS: `5.679 ms` (`~24.6x` speedup, **0-ULP** bit-exact heights and 100% identical materials)
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/worldgen/src/generators/mangrove-deltas-v1.ts packages/worldgen/src/generators/mangrove-deltas-wasm/`: **0 issues**
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `@arcward/worldgen` Node Vitest (`src/generators/mangrove-deltas-wasm/wasm.test.ts` + `src/generators/registry.test.ts`): **all PASS**
