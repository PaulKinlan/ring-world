# 2026-12-09 — `perf-1387-caves-wasm` (`packages/worldgen/src/caves/**`)

**Agent:** `[antigravity gemini-flash-next]`
**Closes:** `#1387`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) kernel accelerating `@arcward/worldgen` 3D cave SDF & chunk column evaluation (`evalCaveColumnDensitiesInto` and `caveSampleIntoWithWasm`) with bit-exact (`0`-ULP IEEE-754 float64) parity against the retained pure-TypeScript reference path (`caveSampleIntoTs`), `0` heap allocations per call, and strict `<= 4,096 B` synchronous compilation without external imports.

## Files Changed

- `packages/worldgen/src/caves/wasm/caves-kernel.wat` — hand-written WAT kernel compiled via `wat2wasm` to **`2,586 bytes`** (`<= 4,096 B` synchronous main-thread/worker cap, zero external imports, 2 pages = 128 KiB initial linear memory growing dynamically for tall column batches):
  - **Per-column Z-plane memoization (`$evalNoise3Cached`):** caches bilinear XY planes `(y0v, y1v)` across consecutive vertical queries sharing `(seed, ix0, fx, iy0, fy, iz0)` so vertical chunk loops compute 3D corner hashing (`avalancheSigned`) and quintic XY fade once per lattice slice.
  - **53-bit `great`-ring index parity (`i64.trunc_f64_u`):** folds high 32-bit epoch bits identically to `Math.floor(ix0 / 0x1_0000_0000) | 0` while preserving exact IEEE-754 evaluation order across `smoothstep`, `clamp`, cavern caverns/tunnels, shaft modulation, builders' undercroft, flood mask, and `applyCavesToDensity`.
  - **Dual entrypoints:** single-sample `evalCaveSample` (`-1.0` sentinel for 1x-per-column lazy province binding) and contiguous batch `evalCaveColumnDensities` evaluating `count` vertical voxels in one Wasm call.
- `packages/worldgen/src/caves/wasm/caves-kernel.wasm` — compiled binary (`2,586 B`, `WebAssembly.validate` PASS).
- `packages/worldgen/src/caves/wasm/build.ts` — reproducible `wat2wasm` compiler with `--check` parity verifier and `<= 4,096 B` cap guard.
- `packages/worldgen/src/caves/wasm/bytes.ts` — generated base64 embedding for bundle-free synchronous compilation across main threads, Web Workers, and Node.
- `packages/worldgen/src/caves/wasm/runtime.ts` — cached synchronous `WebAssembly.Module`/`Instance`, zero-allocation column sync & `<= 64` scalar copy-out, dynamic linear memory growth, and clean `try/catch` fallback for environments without dynamic Wasm compilation (`workerd`).
- `packages/worldgen/src/caves/sdf.ts` — exports `caveSampleIntoTs`, `caveSampleIntoWithWasm`, and `evalCaveColumnDensitiesInto` while preserving `caveSampleInto` zero-alloc signature and transparent fallback (`src/index.ts` unchanged).
- `packages/worldgen/src/caves/wasm.test.ts` — verifies `<= 4,096 B` size & `WebAssembly.validate`, `0`-ULP parity across all 5 presets (`great`, `orbital`, `small`, `tuned`, `bishop`), 1m vertical steps, `s = 0` wrap seam, `caveEntrancesNear` shafts, large-count `mem.grow` (`8,192` samples), `NaN` guards, and `@arcward/perfkit` `measureBudget` chunk speedup (`0` `performance.now()`).

## Measurements

All timings measured with `@arcward/perfkit` `measureBudget` (`18 × 18 × 18 = 5,832 voxels` on `great`, `budget = 2.5 ms`):

| Run | `tsPoint` (`caveSampleIntoTs` loop) | `wasmBatch` (`evalCaveColumnDensitiesInto`) | Speedup |
| --- | ---: | ---: | ---: |
| Baseline `src/caves/caves.test.ts` | `1.471 ms` | — | — |
| Isolated `src/caves/` (`runner 1.00`) | `1.181 ms` | **`0.354 ms`** (`< 0.5 ms` target) | **`3.34x`** |
| Full `@arcward/worldgen` Node suite (`runner 1.00`) | `1.198 ms` | **`0.362 ms`** (`< 0.5 ms` target) | **`3.31x`** |

(`src/caves/caves.test.ts` budgets: `caveSampleInto = 0.843–0.913 us/sample` vs `1.5 us`; `18^3 chunk = 1.323–1.336 ms` vs `2.5 ms`.)

## Verification

- `node packages/worldgen/src/caves/wasm/build.ts --check`: `caves-kernel.wasm: 2586 bytes (<= 4096)`, PASS
- `pnpm exec biome check packages/worldgen/src/caves/`: `12 files`, `0` errors/warnings
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl, lockfile, decisions` PASS
- `pnpm exec turbo run typecheck lint --affected --concurrency=4`: `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/caves/`: `3/3` (`11/11`) PASS (`golden.test.ts` `1/1`, `caves.test.ts` `7/7`, `wasm.test.ts` `3/3`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `46 passed | 1 skipped (47)` (`261 passed | 1 skipped (262)`, `16.79 s`) PASS
- `pnpm --filter @arcward/web build`: `486 ms`, PASS
