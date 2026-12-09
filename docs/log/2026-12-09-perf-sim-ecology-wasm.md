# 2026-12-09 — `perf-sim-ecology-wasm` (`#1484`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/perf-sim-ecology-wasm` (`Closes #1484`)

## Summary

Added a tiny, zero-import synchronous hand-written WAT/WASM acceleration kernel (`ecology-kernel.wasm`, **1,736 bytes <= 4,096 B**) under `packages/sim/src/ecology/wasm/` with incremental dirty-tracked grid caching, exact TypeScript parity fallbacks (`workerd`-safe when runtime Wasm compilation is disabled), and integration into `packages/sim/src/ecology/state.ts`.

## Design & Decisions

1. **Preserving byte-exact `@arcward/worldgen` frame slicing (`ecology.test.ts:75`):**
   - `@arcward/worldgen` already ships a WASM-accelerated `stepEcologyCols` (`PR #1375`), making `@arcward/sim`'s frame-sliced driver (`ecology.test.ts`, 1,024 cells, 8 cols/tick) run in **10.1–11.0 us/tick** and requiring strict byte-identical `encodeEcologyState` output against `stepEcologyGrid`.
   - Instead of altering `worldgen`'s step equations inside `stepEcologySim`, this slice delivers a disjoint `@arcward/sim` kernel targeting the two hottest spatial/cellular workloads in `sim/ecology`:
     - **`sampleAndSummarizeBatch`** (exposed via `sampleLocalEcologyBatch(world, positions, coordsScratch?, batchOut?)` in `packages/sim/src/ecology/state.ts`): fused N-probe bilinear `(sNorm, uNorm)` grid lookup across toroidal seam wrap (`s`) and clamped rim edges (`u`), near-cell damage lookup, per-query producer/consumer biomass sums, and dominant species slot/density selection in planar TypedArray output blocks.
     - **`stepDispersalAndMetrics`**: fixed-point Q0.16 logistic producer succession (damage-tempered viability), consumer metabolic decay, 4-neighbor toroidal Laplace dispersal, damage recovery, and single-pass `f64` biomass/damage aggregation across `[startCol, startCol + sliceCols)`.
2. **Synchronous `<= 4,096 B` zero-import module & memory layout:**
   - `ecology-kernel.wat` compiles via `packages/sim/src/ecology/wasm/build.ts` (`wat2wasm`) to **1,736 bytes** with `0` host imports, enabling synchronous `new WebAssembly.Module` compilation on main threads, Workers, and Node (`bytes.ts` verified in `build.ts --check` without touching runtime loaders or `pnpm-lock.yaml`).
   - Shared prefix `[0..64) roleIsProducer | [curPtr] current u16 | [dmgPtr] damageQ16 u16` with per-`EcologyGrid` `WeakMap` dirty/step caching (`markSimEcologyGridDirty` wired on queued deltas/damages, immediate impulses, slice commits, and `importEcologySnapshot`) and 1–2 contiguous `TypedArray.prototype.set()` slice copies instead of per-column JS subarrays.
   - Pure-TypeScript `*Ts` fallbacks and `setEcologyWasmFallbackForTest(true)` guarantee exact fallback parity where `WebAssembly.Module` compilation is disallowed (e.g., Cloudflare `workerd`).

## Files Changed

- `packages/sim/src/ecology/wasm/ecology-kernel.wat`
- `packages/sim/src/ecology/wasm/ecology-kernel.wasm` (**1,736 bytes <= 4,096 B**)
- `packages/sim/src/ecology/wasm/build.ts`
- `packages/sim/src/ecology/wasm/bytes.ts`
- `packages/sim/src/ecology/wasm/index.ts`
- `packages/sim/src/ecology/wasm/wasm.test.ts`
- `packages/sim/src/ecology/state.ts` (wired `markSimEcologyGridDirty` and `sampleLocalEcologyBatch`; zero changes to `packages/core`, `pnpm-lock.yaml`, or `packages/sim/src/index.ts`)
- `docs/log/2026-12-09-perf-sim-ecology-wasm.md`

## Verification & Measurements

Run on clean tree after final edit (`wat2wasm` + `vitest` + `tools/check` + `turbo` + `vite build`, zero raw `performance.now()` in tests, Rule-9 `measureBudget` with 10x CI ceilings):

- **Kernel build & size guard:** `node packages/sim/src/ecology/wasm/build.ts --check` -> **1,736 bytes (<= 4,096 B)**, `wasm check passed`.
- **Formatter & lint (`ecology/`):** `pnpm biome check packages/sim/src/ecology/` -> `Checked 8 files` (`0` errors/warnings).
- **Unit, parity & budget tests:**
  - Isolated `src/ecology/`: **`2/2` files (`12/12` tests) PASS**
    - `ecology.test.ts` (`7/7` PASS): byte-identical `stepEcologyGrid` vs `stepEcologySim`, sliced tick `10.1 us/tick`.
    - `wasm.test.ts` (`5/5` PASS): `sampleAndSummarizeBatch(256q)` = **`0.0475 ms` vs TS `0.1098 ms` (`2.31x` speedup)**; `stepDispersalAndMetrics(1024 cols)` = **`0.1055 ms` vs TS `0.1814 ms` (`1.72x` speedup)**; `sampleLocalEcologyBatch(512 probes)` = **`0.0806 ms` vs scalar `sampleLocalEcologyAt` `0.1713 ms` (`2.13x` speedup)**.
  - Full `@arcward/sim` Node suite (`pnpm --filter @arcward/sim exec vitest run --project node`): **`37 passed | 1 skipped (38)`**, **`304 passed | 1 skipped (305)`** (`water/capture.test.ts` pre-existing skip; loaded concurrent suite measured `batch(256q)=0.0612 ms (1.86x)`, `dispersal(1024)=0.1004 ms (1.72x)`, `sampleLocalEcologyBatch(512)=0.1100 ms (1.53x)`).
- **Repo invariants:** `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`).
- **Workspace typecheck & lint:** `pnpm turbo run typecheck lint --affected` -> `4/4` PASS (`@arcward/sim`, `@arcward/web`; `@arcward/web` lint `269` files, `@arcward/sim` lint `166` files).
- **Production build:** `pnpm --filter @arcward/web build` -> PASS (`633 modules transformed`, built in `688ms`).
