# 2026-12-09 — `perf-1339-ecology-wasm` (`packages/worldgen/src/ecology/**`)

**Agent:** `[antigravity gemini-flash-next]`
**Closes:** `#1339`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) kernel accelerating `@arcward/worldgen` fixed-point ecology column stepping (`stepEcologyCols`) while keeping 100% bit-exact integer parity with the retained pure-TypeScript reference path (`stepEcologyColsTs`), `0` heap allocations per step call, and strict `<= 4,096 B` synchronous compilation without external imports.

## Files Changed

- `packages/worldgen/src/ecology/wasm/ecology-step-kernel.wat` — hand-written WAT kernel compiled via `wat2wasm` to **`2,645 bytes`** (`<= 4,096 B` synchronous main-thread/worker cap, zero external imports, 8 pages = 512 KiB initial linear memory growing dynamically for wide-row grids):
  - **Fixed per-step metadata header (`0..4095`):** `roleIds` (`u8[32]`), `optTempTenths` (`i16[32]`), `invTempTolQ16` (`u16[32]`), `carryingScaleQ16` (`u16[32]`), hoisted `scratchMigRate` / `scratchEffGrowth` / `scratchBaseMort` (`u16[32]`), per-cell integer scratch (`scratchMigrated` / `scratchDynSuit` / `scratchGain` / `scratchLoss`), and trophic link tables (`<= 256` links).
  - **Column-band halo streaming (`stepEcologyBand`):** processes `[westHalo, band, eastHalo]` slices contiguously in Wasm linear memory (`[0..bCols+1]`), preserving exact `s = 0` toroidal wrap seams and row rim reflection (`0 <= row < rows`).
  - **Bit-exact fixed-point arithmetic:** `i64` saturation guard in `$fillColDynSuit` (`mag >= 131072 || mag * tol >= 131072`), arithmetic shift (`i32.shr_s 1`) migration suitability bias clamped to `[8192, 57344]`, `i32.div_u` producer/filter-feeder logistic headroom (`floor((cap - cur) << 16 / cap)`), trophic links, background stress mortality (`65536 + (65535 - suit)`), scavenger/decomposer mortality-pool recycling, and `damageQ16` recovery.
- `packages/worldgen/src/ecology/wasm/ecology-step-kernel.wasm` — compiled binary (`2,645 B`, `WebAssembly.validate` PASS).
- `packages/worldgen/src/ecology/wasm/build.ts` — reproducible `wat2wasm` builder with `--check` parity verifier and `<= 4,096 B` cap guard.
- `packages/worldgen/src/ecology/wasm/bytes.ts` — generated base64 embedding for synchronous bundle-free compilation on browser main threads, Web Workers, and Node.
- `packages/worldgen/src/ecology/wasm/runtime.ts` — cached synchronous `WebAssembly.Module`/`Instance`, dynamic linear-memory growth with zero-allocation band copies, and clean `try/catch` fallback returning `false` when Wasm compilation is disabled (`workerd`) or link counts exceed `MAX_WASM_LINKS` (`256`).
- `packages/worldgen/src/ecology/grid.ts` — routes `stepEcologyCols` through `stepEcologyColsWasm` with transparent fallback to `stepEcologyColsTs` (exported for parity verification; public `src/index.ts` unchanged).
- `packages/worldgen/src/ecology/wasm.test.ts` — verifies `<= 4,096 B` size & `WebAssembly.validate`, bit-exact (`Uint16Array` `next` & `damageQ16`) parity across all 5 ring classes (`great`, `orbital`, `small`, `tuned`, `bishop`), multi-slice `s = 0` seam splits, config/seasonal overrides (`!runBiology`, `2x` growth/wetness, `+-2_000_000_000` thermal shift, `damageRecovery=0` & `65535`), wide-row memory growth + `> 256` link fallback, and `@arcward/perfkit` `measureBudget` speedup (`0` `performance.now()`).

## Measurements

All timings measured with `@arcward/perfkit` `measureBudget` (`6538 × 8 = 52,304 cells × 32 species`, `3.19 MiB/buf`, `budget = 200 ms`):

| Run | Pure TS (`stepEcologyColsTs`) | WAT/WASM (`stepEcologyCols`) | `stepEcologyGrid` best | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Baseline TS (pre-change `src/ecology/ecology.test.ts`) | — | — | `81.5 ms` | — |
| Isolated `src/ecology/` (`runner 1.48` / `1.23`) | `120.4 ms` | **`44.9 ms`** (`41.4 ms` norm) | **`39.3 ms`** (`33.5 ms` norm) | **`2.68x`** |
| Full `@arcward/worldgen` Node suite (`runner 3.95` / `1.51`) | `538.4 ms` | **`117.7 ms`** (`48.8 ms` norm) | **`66.9 ms`** (`44.4 ms` norm) | **`4.57x`** |

## Verification

- `node packages/worldgen/src/ecology/wasm/build.ts --check`: `ecology-step-kernel.wasm: 2645 bytes (<= 4096)`, PASS
- `pnpm exec biome check packages/worldgen/src/ecology/`: `11 files`, `0` errors/warnings
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl, lockfile, decisions` PASS
- `pnpm exec turbo run typecheck lint --affected --concurrency=4`: `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology/`: `2/2` (`16/16`) PASS (`4.94 s`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `37 passed | 1 pre-existing skipped (src/overview/picture.test.ts) (38)` (`225 passed | 1 skipped (226)`, `36.88 s`) PASS
- `pnpm --filter @arcward/web build`: `531 modules` (`849 ms`), PASS
