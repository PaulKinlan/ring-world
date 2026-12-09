# Log: `@arcward/worldgen` Ecology Grid, Food-Web & Season WAT/WASM Kernel (`ecology-kernel.wasm`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Task:** Refs #736 — zero-import WAT/WASM kernel accelerating `createEcologyGrid` suitability fill, `totalSpeciesMass`, `buildFoodWeb` Q16 packing, and `evalSeasonForcing`
- **Branch:** `antigravity/perf-wasm-worldgen-ecology-grid-kernel`

## What Was Done

1. **Hand-written zero-import WAT kernel ([`ecology-kernel.wat`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/wasm/ecology-kernel.wat) -> [`ecology-kernel.wasm`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/wasm/ecology-kernel.wasm), `2,140 B <= 4,096 B`):**
   - Zero WASM imports (`WebAssembly.Module.imports(mod).length === 0`) and fixed 4-page (`256 KiB`) static linear memory (`0` `memory.grow`).
   - Implements exact JS `Math.round` semantics (`$jsRound`) and FreeBSD fdlibm Cody-Waite 3-round trigonometric reduction (`$kernelSin`, `$kernelCos`) so every output matches pure TypeScript bit-for-bit (`0` ULP / exact integer equality).
   - Exports `packSpeciesSuitParams`, `quantiseFloatBatchQ16`, `fillSuitabilityBatch`, `sumSpeciesMassStrided` (`i64` exact mass reduction), and `evalSeasonForcing`.
2. **Runtime & Build Upgrades ([`build.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/wasm/build.ts), [`bytes.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/wasm/bytes.ts), [`runtime.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b49ec2b41/packages/worldgen/src/ecology/wasm/runtime.ts)):**
   - Keeps `ecology-step-kernel.wasm` (`2,645 B`, `0` imports) intact and adds `ecology-kernel.wasm` (`2,140 B`, `0` imports) to `build.ts` & `bytes.ts`.
   - Replaces host `atob()` with pure-JS `B64_LUT` decoder (`decodeBase64NoAtob`) for both kernels and falls back cleanly to pure TS when `WebAssembly` is unavailable.
3. **Minimal Wiring ([`grid.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/grid.ts), [`food-web.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/food-web.ts), [`season.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/season.ts)):**
   - Batches `createEcologyGrid` static suitability into 512-cell callback-free WASM chunks (`fillSuitabilityChunkWasm`) and accelerates `totalSpeciesMass` via `sumSpeciesMassWasm`.
   - Wires `buildFoodWeb` Q16 role table packing (`quantiseFoodWebQ16Wasm`) and `evalSeasonForcing` (`evalSeasonForcingWasm`, normalising `-0 -> 0` in TS fallback).
4. **Tests ([`wasm.test.ts`](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/ecology/wasm/wasm.test.ts)):**
   - Verifies `<= 4,096 B` cap, `0` WASM imports, `atob`-free decode, dense 65,536-phase `evalSeasonForcing` parity (`0` diff incl. `-0`, `NaN`, `Infinity`), full preset + O'Neill cylinder `createEcologyGrid` / `buildFoodWeb` / `totalSpeciesMass` bit-exact parity, trap/fallback safety, and Rule-9 `10x` `@arcward/perfkit` `measureBudget` timing (`0` raw `performance.now()`, no relative ratio assertions).

## Verification

- `node packages/worldgen/src/ecology/wasm/build.ts --check`: PASS (`ecology-step-kernel.wasm` `2,645 B`, `ecology-kernel.wasm` `2,140 B`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology/`: PASS (`3/3` files, `23/23` tests).
  - `fillSuitabilityChunkWasm` (`16x(512x32)`): WASM `0.576 ms` vs TS `0.937 ms` (`1.63x`, `factor=1.00`, Rule-9 budget `<= 16.0 ms` / `10x` cap `160.0 ms`).
  - `stepEcologyCols` (`6538x8x32`): WASM `31.9 ms` vs TS `74.2 ms` (`2.33x`, `factor=1.00`).
- `pnpm exec biome check packages/worldgen/src/ecology/`: PASS (`13` files).
- `pnpm --filter @arcward/worldgen run typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS (`1,455` modules, `1.22 s`).
