# Session Log — 2026-12-09: `@arcward/noise` `noise-warp` WAT/WASM Kernel (`#9616`)

Tool / model: `antigravity` (`gemini-flash-next`, `worldgen-terrain` swarm worker)
Branch: `antigravity/perf-wasm-noise-warp-kernel`

## What Was Done

1. **Audited candidate hot-loop targets off `origin/main` (`#9616`):**
   - `packages/render/src/upper-sprites/model.ts`: skipped (O(1) 36-float uniform packer; no hot loop).
   - `packages/sim/src/markings/`: skipped (`surface.ts` already covered upstream; `log.ts` is Map CRUD/sorting).
   - `packages/noise/src/fractal.ts`: `warp2` had no WASM acceleration while `packages/noise/src/wasm/runtime.ts` still used `atob` (`0` open PR overlaps, `0` remote `noise` branches).
2. **Implemented zero-import `packages/noise/wasm/noise-warp.wat` (`noise-warp.wasm` = `4,093` bytes `<= 4,096`):**
   - Static fixed 5-page linear memory (`(memory (export "mem") 5 5)`, `327,680` bytes, `0 memory.grow`), `0` imports.
   - Exports `mem`, `eval_warp`, `eval_warp_batch`, and `fill_warp_tile`.
   - Replaced `eval_cell_simd` cross-boundary calls inside scalar/batch octave loops with a single pure inline GPR/FPR `$eval_fbm_batch` kernel shared across `eval_warp`, `eval_warp_batch` (three passes: X displacement, Y displacement, final displaced FBM), and `fill_warp_tile`'s final pass, paired with SIMD column-hoisted row-coherent `$fill_tile_one` for the two unwarped regular-grid displacement fields.
3. **Wired runtime, build script, exports, benchmarks, and tests (`packages/noise/`):**
   - `packages/noise/wasm/build.ts`: added `'noise-warp'` to `MODULES`, regenerating `packages/noise/wasm/noise-warp.wasm` and `packages/noise/src/wasm/bytes.ts` (`WARP_WASM_B64`).
   - `packages/noise/src/wasm/runtime.ts`: replaced `atob` with `Int16Array(128)` `B64_LUT` decoder, added `NoiseWasmModules.warp?: WebAssembly.Module`, `getNoiseWarpWasmBytes()`, `warp2Wasm()`, `warp2Batch()`, and `warp2Tile()` with full `workerd` / huge-period TS fallback.
   - `packages/noise/src/index.ts`: exported `getNoiseWarpWasmBytes`, `warp2Batch`, `warp2Tile`, and `warp2Wasm`.
   - `packages/noise/src/wasm/wasm.test.ts` & `packages/noise/src/wasm/warp.test.ts`: verified `<= 4,096 B`, `0` imports, `WebAssembly.validate`, fixed 5-page memory, `B64_LUT` `atob`-free decode, `wasm:build --check`, `0`-ULP (`sameBits`) bit-identity against `warp2` across edge coordinates/NaN/Inf/batches/tiles (`> 256` width and `> 8,192` height chunks), forced TS fallback, and Rule-9 budgets.
   - `packages/noise/src/noise.bench.ts`: added `warp2Tile 65x65 (8o)` and `warp2Batch 4096 (8o)` standalone V8-JIT measurements.

## What Was Learned

- Calling a SIMD 4-corner cell helper inside the per-sample octave loop suffered GPR<->SIMD domain-crossing and call overhead (`232.9 ns/sample` vs V8-JIT `224.9 ns/sample` in standalone Node, hidden inside Vitest by Vite transform overhead).
- Sharing one inlined pure-scalar `$eval_fbm_batch` kernel for `eval_warp_batch` and the final pass of `fill_warp_tile` cut both `.wasm` size (`4,093 B`) and standalone Node runtime (`161.6 ns/call` for `warp2Batch`, `87.2 ns/call` for `warp2Tile` vs TS `214.9 ns/call`), while preserving bit-exact IEEE-754 identity.

## Measurements & Verification

Measured after final edits on Apple Silicon (Node `v25.3.0`):

- **WASM sizes (`pnpm --filter @arcward/noise wasm:check`):**
  - `noise-fractal.wasm`: `3,451` bytes (`<= 4,096`)
  - `noise-tile.wasm`: `1,986` bytes (`<= 4,096`)
  - `noise-warp.wasm`: `4,093` bytes (`<= 4,096`)
- **Standalone Node V8-JIT (`pnpm --filter @arcward/noise bench`, best of 5):**
  - `warp2 8 octaves`: `214.9 ns/call` (baseline TS)
  - `warp2Tile 65x65 (8o)`: `87.2 ns/call` (`2.46x` faster vs `warp2`)
  - `warp2Batch 4096 (8o)`: `161.6 ns/call` (`1.33x` faster vs `warp2`)
- **Vitest `@arcward/perfkit` `measureBudget` (`warp.test.ts`):**
  - `warp2Tile(65x65)`: `0.3795 ms` vs TS `10.5616 ms` (`27.83x`)
  - `warp2Batch(4096)`: `0.6278 ms` vs TS `9.7824 ms` (`15.58x`)
  - `warp2Wasm`: `223.0 ns` vs TS `2394.1 ns` (`10.73x`)
- **Checks run cleanly after final edits:**
  - `pnpm exec biome check --write packages/noise/`: `Checked 23 files` (`RC=0`)
  - `pnpm --filter @arcward/noise wasm:check`: `PASS` (`RC=0`)
  - `pnpm --filter @arcward/noise typecheck`: `PASS` (`RC=0`)
  - `pnpm --filter @arcward/noise exec vitest run --project node`: `6/6` files, `56/56` tests `PASS`
  - `pnpm --filter @arcward/noise bench`: `PASS` (`RC=0`)
  - `node tools/check/src/cli.ts`: `17/17` repo checks `PASS` (`RC=0`)
  - `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests `PASS`
  - `pnpm --filter @arcward/web run build`: `PASS` (`RC=0`)
  - `#8544` IP grep across all modified/added files + log: `0` hits

## Left Unfinished

- Ready for coordinator review / PR integration on `origin/antigravity/perf-wasm-noise-warp-kernel`.
