# 2026-12-11 — Batch 2-Wide SIMD WAT/WASM Pass-2 Pipeline for `placePlants` (`Refs #1203`)

**Tool / Model:** `[antigravity auto]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-wasm-worldgen-plants-pass2`

## Summary

Replaced the per-candidate scalar JS↔WASM terrain evaluation loop in `packages/worldgen/src/life/placement/place.ts` (~6,000 scalar JS↔WASM boundary crossings per forested tile) with a 5-module, zero-import, `<= 4,096 B` hand-written WAT/WASM Pass-2 batch pipeline (`packages/worldgen/src/life/placement/wasm/pass2-batch/`) using 2-point packed `v128` `f64x2` SIMD, a Morton Z-order spatial pre-sort, a generation-tagged `u16` per-octave gradient vertex cache (`o = 7..11`), and an in-WASM gully + single-province river carver.

All 15 golden fingerprints and an exhaustive 455-tile cross-preset sweep (`49,985` trees across all 5 ring classes, carve modes `0..5`, wrap seams, rim walls, terraced provinces, multi-chunk `4,096`-tree capped tiles, and closed O'Neill Option B cylinders) achieve **0-ULP bit-exact parity** (`0` `Uint32Array` bit diffs vs retained fallback) while accelerating end-to-end `placePlants()` by **`1.90×–2.32×`** on dense golden forest tiles (`~1.0–2.1 ms -> 0.50–1.10 ms`) and **`1.53×–2.05×`** across the 4-tile-per-preset official workload.

## Architecture (`packages/worldgen/src/life/placement/wasm/pass2-batch/`)

Every module is strictly `<= 4,096 B` (for synchronous `new WebAssembly.Module` compilation), declares `0` imports, and uses fixed static linear memory (`0` `memory.grow`):

| Module | `.wasm` Size | Static Pages | Responsibility |
| --- | ---: | ---: | --- |
| `pass2-prep-prov.wat` / `.wasm` | `3,490 B` | `16` | 4,096-cell Morton Z-order counting sort, center / `dx` / `dy` coordinate generation, rim-scale evaluation, active-Voronoi province blend (with single-site stencil promotion), sparse ridged & terrace tracking |
| `pass2-noise-single.wat` / `.wasm` | `3,818 B` | `13` | 2-point packed `f64x2` SIMD `fbm` (+ optional sparse `ridged` & `eval_builder` export), zero inner-loop function calls, generation-tagged `u16` lazy vertex cache (`o = 7..11`), fast `noWrap` copy path, exact mixed-terrace finish |
| `pass2-noise-dual.wat` / `.wasm` | `4,083 B` | `13` | Co-evaluated 2-point packed `f64x2` SIMD `fbm + ridged` sharing cell coordinates, `floor`, wrap, and quintic fades (`vu`/`vv`), zero inner-loop calls, `u16` vertex cache (`o = 7..11`), base-height + band + rim-wall combiner |
| `pass2-gully.wat` / `.wasm` | `3,540 B` | `3` | Multi-cell gully carver (`modes 1..4`, stencil-safe `S_NO_GULLY` fast reject) plus single-province lake-free river-segment carver (`mode = 5`, up to 8 lattice cells, 16 segments, 32 bucket entries in exact bucket order) |
| `pass2-filter-emit.wat` / `.wasm` | `3,779 B` | `8` | `filter_center`, `filter_dx`, `filter_dy_and_emit`: exact habitat/altitude/wetness/material/slope filters, ascending `(rank, species, cell)` sort, cross-chunk `< 0.25 m²` collision suppression, 8-float instance packing (`xxHash32`) |

### Key Implementation Details

- **Splitting `single` vs `dual` SIMD noise modules:** Keeping single-field (`fbm`-only + sparse `ridged` + `eval_builder`) and dual-field (co-evaluated `fbm + ridged`) in separate `<= 4,096 B` modules eliminated all inner-loop function calls (`~80,770` calls/tile), dropping dual noise evaluation from `1.205 ms` to `0.447 ms` while keeping the `u16` vertex cache (`+1.30×` speedup vs uncached direct hashing).
- **Morton Z-order spatial pre-sort + 2,048-candidate chunking:** Preserves deterministic cross-chunk rank order (`sortOrder` before chunking when `preCount > 2,048`) while maximizing `u16` vertex cache locality (`9,040–12,621` cached vertices reused per tile).
- **Zero-alloc Pass-1 fast path in `place.ts`:** When `canUsePass2Batch` holds, Pass 1 skips populating 6 legacy per-candidate scratch arrays (`preNTs0`, `preNS`, `preU`, `preUAbs`, `preWeight`, `preCover`) because `pass2-prep-prov` derives them directly from `(candDs, candDu, candCell)` inside WASM.
- **Safe fallback preserved:** Retained scalar Pass-2 fallback remains intact and toggleable via `setPass2BatchWasmDisabledForTest(true)` for non-`'ring-v1'` generators, multi-block / lake river tiles (`mode = 0`), tiles with `> 16` active Voronoi sites, or `> 32` species.

## Parity & Verification

- **Reproducible build check:** `node --experimental-strip-types packages/worldgen/src/life/placement/wasm/pass2-batch/build.ts --check` — all 5 binaries `<= 4,096 B`, byte-identical to `bytes.ts`.
- **Exhaustive 0-ULP parity sweep (Node):** `455` tiles across all 5 ring classes (`small`, `bishop`, `orbital`, `tuned`, `great`) + closed O'Neill Option B (`269` non-empty tiles, `49,985` trees, modes `{0: 55, 1: 28, 2: 95, 3: 67, 4: 2, 5: 22}`) -> **`0` bit diffs**.
- **Automated test suite (`packages/worldgen`):**
  - `src/life/placement/wasm/pass2-batch/wasm.test.ts --repeats 5`: **4/4 passed × 6 runs** (binary budgets / 0 imports / static memory / `bytes.ts` match; 0-ULP parity across all 15 golden cases + 80 spread tiles + 12 Option-B tiles exercising modes `1, 2, 3, 5`; multi-chunk `> 2,048` candidate + `4,096`-tree capped 0-ULP parity; Rule-9 `measureBudget` check at `~0.62–1.16 ms` normalized vs `2 ms` budget).
  - Full placement & life WASM suites (`src/life/placement/ src/life/wasm/`): **8/8 files, 41/41 tests passed** (all 15 golden 64-bit hashes unchanged).
- **Repo checks & package checks:** `19/19` repo checks (`tools/check/src/cli.ts`, including `wasm-budget`, `test-hygiene`, `ip-hygiene`), `@arcward/worldgen` `lint` (`498` files), and `typecheck` passed.

## Measurements (Interleaved A/B, Node v25.3.0, Apple Silicon)

### Golden Forest Tiles (30 interleaved A/B pairs per tile)

| Preset | Trees | Carve Mode | Baseline (Retained Pass-2) | Batch SIMD Pass-2 | Speedup (Mean / Paired Med) |
| --- | ---: | --- | ---: | ---: | ---: |
| `small` | `376` | `mode=5` (river) | `1.939 ms` | `0.836 ms` | **`2.32×`** / `2.31×` |
| `bishop` | `772` | `mode=3` (multi-cell gully) | `1.032 ms` | `0.504 ms` | **`2.05×`** / `1.93×` |
| `orbital` | `240` | `mode=3` (terraced) | `1.900 ms` | `0.949 ms` | **`2.00×`** / `1.98×` |
| `great` | `1,154` | `mode=2` (single-cell gully) | `2.079 ms` | `1.096 ms` | **`1.90×`** / `1.99×` |
| `tuned` | `183` | `mode=1` (no gully) | `0.995 ms` | `0.523 ms` | **`1.90×`** / `1.91×` |

### Official `perf.browser.test.ts` 4-Tile-Per-Preset Workload (25 interleaved rounds, Node)

| Preset | Avg Trees / Tile | Baseline (ms / tile) | Batch SIMD Pass-2 (ms / tile) | Speedup (Mean / Paired Med) |
| --- | ---: | ---: | ---: | ---: |
| `orbital` | `416` | `1.580 ms` | `0.771 ms` | **`2.05×`** / `2.17×` |
| `great` | `354` | `1.444 ms` | `0.735 ms` | **`1.96×`** / `1.92×` |
| `small` | `269` | `0.765 ms` | `0.439 ms` | **`1.74×`** |
| `bishop` | `407` | `1.355 ms` | `0.848 ms` | **`1.60×`** / `1.85×` |
| `tuned` | `331` | `1.140 ms` | `0.745 ms` | **`1.53×`** / `1.68×` |

### Real Chromium Browser Verification (`@arcward/worldgen:test:browser`, `9776abb7e`, `0` cached)

- **`pnpm check` (full workspace + real Chromium):** `19/19` repo checks, `14/14` affected lint/typecheck/Node/build tasks (incl. `@arcward/web:test:node` `321/321` files / `1,887/1,887` tests), and `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests passed in `8.36 s`**.
- **Live Chromium `src/life/placement/perf.browser.test.ts` (4 tiles per preset, budget `2 ms`):**
  - `small`: **`0.684 ms/tile`** (`0.595 ms` normalized, `factor = 1.15`)
  - `tuned`: **`1.071 ms/tile`** (`1.020 ms` normalized, `factor = 1.05`)
  - `great`: **`1.124 ms/tile`** (`0.938 ms` normalized, `factor = 1.31`)
  - `orbital`: **`1.129 ms/tile`** (`1.101 ms` normalized, `factor = 1.02`)
- **`src/life/placement/golden.browser.test.ts`:** PASS (`94 ms`, all 15 golden 64-bit hashes bit-exact in Chromium).
