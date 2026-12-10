# Log: Accelerate cold `provinceCarve` via fused WAT `prepareCellMasksAndActive` and carving-only water network

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-worldgen-province-carve`
- **Base:** `origin/main` (`1fa129bba`)

## Problem

Profiling cold-boot and streaming terrain/feature generation in `@arcward/worldgen` showed that cold `provinceCarve(ctx, provinceId)` averaged **`~5.06 ms/prov`** on `small` rings (`~20,900–30,000` lattice cells per province) and accounted for **`~81.5%`** of `sectorFeatures` runtime:

1. **Unused full-network work inside `provinceCarve`:** `provinceCarve` called `generateWaterNetwork(ctx, provinceId)`, which unconditionally ran `findFeatures` (`~0.49 ms/prov`), lake boundary polygon extraction (`~0.15 ms/prov`), an unused `groundM` Float32 copy (`~120 KB/prov`), an unconditional full-grid `lakeCells` `Map` build in `buildTreeImpl` even when no inflow hit a lake, and two separate `b.n` scans in `finishLakesImpl`. None of `features`, `lakes[*].polygon`, or `groundM` are read by `prepareProvince`.
2. **Three full-lattice JS loops inside `prepareProvince` (`~1.35–1.72 ms/prov` on `small`):** Even with `prepTopoAndMainUp`, `finalizeSegmentProps`, `buildBucketsPhase1/2`, and `buildLakeNear` already in `carve-kernel.wat`, `prepareProvince` still executed three separate `0..n` JS loops over `~21k–30k` cells:
   - Scanning all `n` cells to emit the `~175` river/stream/lake outlet segments (`prepare.ts`).
   - Masking `lakeIndex` (`0xffff` for non-lake cells) into Wasm memory before `buildLakeNear`.
   - Computing `gullyDir` for every land cell and searching `net.crossings.find((x) => x.dir === 1)` inside the loop.

## Changes

All changes stay strictly inside `packages/worldgen/src/water/` and preserve **100% bit-exact parity** with the pure-TS reference and every golden fixture (`terrain/golden.test.ts` untouched):

1. **Carving-only water network (`packages/worldgen/src/water/network/{lakes.ts,tree.ts,network.ts}`):**
   - Added optional `skipOutlines = false` parameter to `finishLakes`, `finishLakesTs`, and `finishTree` so callers that only need lake heights/depths/masks skip boundary polygon extraction.
   - Fused the two `0..b.n` loops in `finishLakesImpl` into a single pass (checking `CELL_IN` first).
   - Made `lakeCells` map construction inside `buildTreeImpl` lazy so it is only allocated when an inflow path actually caps a lake cell.
   - Replaced `Float32Array.from(b.ground / b.level / b.q)` with `new Float32Array(...)` (bit-identical IEEE-754 f64→f32 typed-array conversion without iterator overhead).
   - Added `generateWaterNetworkForCarve(ctx, provinceId)` skipping `findFeatures`, lake polygon extraction, and the `groundM` copy, and wired `provinceCarve` to call it.
2. **Fused WAT kernel `prepareCellMasksAndActive` (`packages/worldgen/src/water/carve/wasm/{carve-kernel.wat,carve-kernel.wasm,bytes.ts,index.ts}` + `prepare.ts`):**
   - Added exported `prepareCellMasksAndActive(n: i32): i32` to `carve-kernel.wat`, reusing dead `INDEG` / `QUEUE` scratch memory (`696,320..1,023,999`) after `prepTopoAndMainUp` completes — **zero extra Wasm memory pages**, **zero imports**, and **`2,431 B`** compiled (`<= 4,096 B` synchronous `new WebAssembly.Module` budget; up `+294 B` from `2,137 B`).
   - In a single Wasm pass over `0..n`, `prepareCellMasksAndActive`:
     1. Masks `LAKE_INDEX[c] = 0xffff` whenever `(NET_FLAGS[c] & CELL_LAKE) === 0`.
     2. Writes `GULLY_DIR[c]` for all cells and records rare `DOWN_OUTFLOW` land cells into `OUTFLOW_META[1..20479]` (with exact count in `OUTFLOW_META[0]` and safe JS fallback if `outflowCount > CARVE_WASM_MAX_OUTFLOW_CELLS`).
     3. Compacts active river/stream/lake cells into `ACTIVE_CELLS[0..activeCount)` in ascending cell order so `prepareProvince` only visits `~175` active cells instead of `~30,000`.
   - Hoisted `outCrossing = net.crossings.find((x) => x.dir === 1)` once per `prepareProvince` call and extracted `outflowGullyDirection` shared cleanly by both WASM and pure-TS fallback paths.
3. **Differential, edge-case, and `measureBudget` tests (`packages/worldgen/src/water/carve/wasm/wasm.test.ts`):**
   - Verified binary size (`2,431 B <= 4,096 B`), `0` imports, byte-exact match against `CARVE_KERNEL_WASM_B64`, and `build.ts --check`.
   - Verified bit-exact `prepareProvince` parity between `generateWaterNetworkForCarve` vs `generateWaterNetwork` AND between WASM vs TS fallback across all 5 ring classes (`small`, `orbital`, `great`, `bishop`, `tuned`) and seam provinces (asserting `DOWN_OUTFLOW` provinces are exercised).
   - Added direct bounds-clamping tests (`n <= 0`, `n > CARVE_WASM_MAX_N`) and a synthetic multi-`DOWN_OUTFLOW` / lake / sea / closed-basin parity test.
   - Added `@arcward/perfkit` `measureBudget` benchmarks for both `prepareProvince` (`great` and `small`) and cold `provinceCarve` (`12` distinct `small` provinces).

## Measurements

Measured on Apple Silicon (`node v25.3.0`, Vitest Node project, `@arcward/perfkit` `measureBudget`, 5x repeats):

| Metric | Before / Baseline | After (this branch) | Change |
| --- | --- | --- | --- |
| `carve-kernel.wasm` binary size | `2,137 B` (`0` imports) | **`2,431 B`** (`0` imports, `<= 4,096 B`) | `+294 B`, `0` extra Wasm pages |
| `prepareProvince` `great` (`106×106`, `11,236` cells) | TS `0.662–0.701 ms` | WASM **`0.072–0.099 ms`** | **`7.0x–9.6x`** vs TS |
| `prepareProvince` `small` (`173×121`, `20,933` cells) | TS `1.296–1.535 ms` | WASM **`0.181–0.196 ms`** | **`6.8x–8.5x`** vs TS |
| Cold `provinceCarve` `small` (distinct provinces) | `~5.06 ms/prov` (`origin/main` `3041f3564`) | **`2.29–2.53 ms/prov`** (`12` provs, `factor=1.00`) | **`~2.0x–2.2x`** faster cold build |
| `src/features/features.test.ts` standalone runtime | `~26.0 s` (pre-`#4754`+this) | **`3.77 s`** (`small` coldWater `27.00 ms < 30 ms` budget) | **`~6.9x`** faster suite |
| `src/terrain/golden.test.ts` (`20` tiles × `5` presets) | `0` drift | **`0` drift** (`694 ms` standalone) | 100% bit-exact |

## Verification

- `node --experimental-strip-types packages/worldgen/src/water/carve/wasm/build.ts --check` — PASS (`2431 bytes <= 4096`)
- `pnpm --filter @arcward/worldgen exec biome check src/water/` — PASS (`52` files, `0` errors)
- `pnpm --filter @arcward/worldgen typecheck` — PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 5 src/water/carve/wasm/wasm.test.ts` — PASS (`5/5` tests × `5` repeats)
- `pnpm --filter @arcward/worldgen test:node` — PASS (`124/125` files, `674/675` tests, `1` pre-existing skip, `32.58 s`)
- `pnpm check --browser=none` — PASS on `0a025f523` in `75 s` (`18/18` repo checks; `@arcward/worldgen`, `@arcward/sim`, `@arcward/collector`, `@arcward/web` `270/270` / `1,538/1,538`)
- Full `pnpm check` (uncached `@arcward/worldgen:test:browser` under `[chromium-slot]`): **`pnpm check passed on d2c7ad772 in 21 s`** (`18/18` repo checks in `3.0 s`; `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests** in `4.23 s`, `0` golden drift in Chromium; `@arcward/web:test:node` + `@arcward/web:build` green).
